"""Proposals: changes the LLM suggests (a better script, a new check, another schedule, a check
switched off) and the owner approves or rejects.

Approving applies the change through the same store code as the owner's own edit, so it gets
the same validation; when that fails the proposal is `failed` with the error. The LLM never
saves a check itself. A script proposal carries the result of the Test run the model made of
exactly that script (kept in the payload under `test`, shown apart by the API)."""

from __future__ import annotations

import json
import time
from typing import TYPE_CHECKING, Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    field_validator,
    model_validator,
)

from .schemas import (
    MAX_INTERVAL_S,
    MIN_INTERVAL_S,
    SLUG_PATTERN,
    Proposal,
    check_cron,
)
from .store import JobError, valid_slug

if TYPE_CHECKING:
    from ..context import AppContext

Kind = Literal["improve_script", "new_check", "schedule", "disable"]
KINDS: tuple[str, ...] = ("improve_script", "new_check", "schedule", "disable")
SCRIPT_KINDS = ("improve_script", "new_check")
Status = Literal["pending", "approved", "rejected", "failed"]
DecidedBy = Literal["web", "telegram"]
_COLUMNS = (
    "id, kind, job_slug, payload, reason, source_kind, source_id, status, error, created, "
    "decided, decided_by"
)


class ProposalError(Exception):
    """A proposal that cannot be made or decided; the message is for the caller."""


class ProposalNotFound(ProposalError):
    pass


class ProposalClosed(ProposalError):
    """Decided already."""


class ImproveScript(BaseModel):
    model_config = ConfigDict(extra="forbid")

    script: str = Field(min_length=1)
    note: str | None = None


class NewCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str = Field(pattern=SLUG_PATTERN)
    name: str = Field(min_length=1)
    script: str = Field(min_length=1)
    note: str = ""
    interval_s: int | None = Field(default=None, ge=MIN_INTERVAL_S, le=MAX_INTERVAL_S)
    cron: str | None = None
    notify: Literal["always", "changed", "warn_crit", "never"] | None = None

    @field_validator("cron")
    @classmethod
    def _cron(cls, value: str | None) -> str | None:
        return check_cron(value) if value else None

    @model_validator(mode="after")
    def _one_schedule(self) -> NewCheck:
        if self.interval_s and self.cron:
            raise ValueError("a check has an interval or a cron schedule, not both")
        return self


class ScheduleChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    interval_s: int | None = Field(default=None, ge=MIN_INTERVAL_S, le=MAX_INTERVAL_S)
    cron: str | None = None

    @field_validator("cron")
    @classmethod
    def _cron(cls, value: str | None) -> str | None:
        return check_cron(value) if value else None

    @model_validator(mode="after")
    def _one_schedule(self) -> ScheduleChange:
        if self.interval_s and self.cron:
            raise ValueError("a check has an interval or a cron schedule, not both")
        return self


class Disable(BaseModel):
    model_config = ConfigDict(extra="forbid")


PAYLOADS: dict[str, type[BaseModel]] = {
    "improve_script": ImproveScript,
    "new_check": NewCheck,
    "schedule": ScheduleChange,
    "disable": Disable,
}


def payload_of(kind: str, data: dict[str, Any]) -> dict[str, Any]:
    """The payload checked against its kind's shape (ProposalError names what is wrong)."""
    try:
        return PAYLOADS[kind].model_validate(data).model_dump(exclude_none=True)
    except ValidationError as exc:
        problems = "; ".join(
            f"{'.'.join(str(p) for p in e['loc']) or kind}: {e['msg']}" for e in exc.errors()
        )
        raise ProposalError(problems) from None


def proposal_dict(row: Any) -> dict[str, Any]:
    out = dict(row)
    payload = json.loads(out["payload"]) if out.get("payload") else {}
    out["test"] = payload.pop("test", None)
    out["payload"] = payload
    return out


class Proposals:
    def __init__(self, app: AppContext):
        self.app = app

    @property
    def _jobs(self) -> Any:
        return self.app.jobs.store

    # ------------------------------------------------------------------ reading

    async def get(self, proposal_id: int) -> dict[str, Any]:
        row = await self.app.db.fetchone(
            f"SELECT {_COLUMNS} FROM proposals WHERE id = ?", (proposal_id,)
        )
        if row is None:
            raise ProposalNotFound(f"no proposal {proposal_id}")
        return proposal_dict(row)

    async def list(self, status: str | None = None) -> list[dict[str, Any]]:
        """Newest first; only those with `status` when given."""
        rows = await self.app.db.fetchall(
            f"SELECT {_COLUMNS} FROM proposals WHERE (? IS NULL OR status = ?) "
            "ORDER BY created DESC, id DESC",
            (status, status),
        )
        return [proposal_dict(r) for r in rows]

    async def pending_count(self) -> int:
        row = await self.app.db.fetchone(
            "SELECT COUNT(*) AS n FROM proposals WHERE status = 'pending'"
        )
        return int(row["n"]) if row else 0

    async def pending_by_check(self) -> dict[str, int]:
        """check slug -> its pending proposals (a new check that does not exist yet is not
        counted)."""
        rows = await self.app.db.fetchall(
            "SELECT job_slug, COUNT(*) AS n FROM proposals WHERE status = 'pending' "
            "AND kind != 'new_check' GROUP BY job_slug"
        )
        return {r["job_slug"]: int(r["n"]) for r in rows}

    async def view(self, proposal: dict[str, Any]) -> Proposal:
        """The API's shape: the check's name and what it is now (for a diff)."""
        is_new = proposal["kind"] == "new_check"
        job = None if is_new else await self._jobs.get(proposal["job_slug"])
        return Proposal.model_validate(
            {
                **proposal,
                "job_name": proposal["payload"].get("name") if is_new else job and job["name"],
                "check_deleted": not is_new and job is None,
                "current": job,
            }
        )

    # ------------------------------------------------------------------ making

    async def create(
        self,
        kind: str,
        job_slug: str,
        payload: dict[str, Any],
        reason: str,
        source_kind: str,
        source_id: str | None,
        test: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """File a pending proposal; ProposalError says why it cannot be made."""
        if kind not in PAYLOADS:
            raise ProposalError(f"kind: one of {', '.join(KINDS)}")
        body = payload_of(kind, payload)
        if kind == "new_check":
            job_slug = body["slug"]
            if not valid_slug(job_slug):
                raise ProposalError("slug: use lowercase letters, digits, - _ and ':' parts")
            if await self._jobs.get(job_slug) is not None:
                raise ProposalError(f"a job {job_slug!r} exists already")
        else:
            job = await self._jobs.get(job_slug)
            if job is None or job["kind"] != "check":
                raise ProposalError(f"no check {job_slug!r} (checks_list shows them)")
        if kind in SCRIPT_KINDS:
            from . import script as scripts

            try:
                scripts.validate(body["script"])
            except ValueError as exc:
                raise ProposalError(f"script: {exc}") from None
        stored = {**body, "test": test} if test is not None else body
        new_id = await self.app.db.execute(
            "INSERT INTO proposals (kind, job_slug, payload, reason, source_kind, source_id, "
            "status, created) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)",
            (
                kind,
                job_slug,
                json.dumps(stored, ensure_ascii=False),
                reason.strip(),
                source_kind,
                source_id,
                time.time(),
            ),
        )
        proposal = await self.get(int(new_id))
        self.app.events.publish(
            "proposal.created",
            {
                "id": proposal["id"],
                "kind": kind,
                "job_slug": job_slug,
                "reason": proposal["reason"],
            },
        )
        return proposal

    # ------------------------------------------------------------------ deciding

    async def decide(self, proposal_id: int, approve: bool, by: DecidedBy) -> dict[str, Any]:
        """Approve (apply the change; `failed` with the error when it does not apply) or reject
        a pending proposal. ProposalClosed when it was decided already; a pending proposal
        whose check was deleted can only be rejected (ProposalError)."""
        proposal = await self.get(proposal_id)
        if proposal["status"] != "pending":
            raise ProposalClosed(f"proposal {proposal_id} is {proposal['status']} already")
        status: str = "rejected"
        error: str | None = None
        if approve:
            if (
                proposal["kind"] != "new_check"
                and await self._jobs.get(proposal["job_slug"]) is None
            ):
                raise ProposalError(
                    f"the check {proposal['job_slug']!r} was deleted: the proposal can only "
                    "be rejected"
                )
            try:
                await self._apply(proposal)
                status = "approved"
            except (JobError, ProposalError, ValueError) as exc:
                status, error = "failed", str(exc)
        won = await self.app.db.write(
            "UPDATE proposals SET status = ?, error = ?, decided = ?, decided_by = ? "
            "WHERE id = ? AND status = 'pending'",
            (status, error, time.time(), by, proposal_id),
        )
        if not won:
            raise ProposalClosed(f"proposal {proposal_id} was decided meanwhile")
        decided = await self.get(proposal_id)
        self.app.events.publish(
            "proposal.decided",
            {
                "id": proposal_id,
                "kind": decided["kind"],
                "job_slug": decided["job_slug"],
                "status": status,
                "error": error,
                "decided_by": by,
            },
        )
        return decided

    async def _apply(self, proposal: dict[str, Any]) -> None:
        store = self._jobs
        slug, body = proposal["job_slug"], proposal["payload"]
        match proposal["kind"]:
            case "improve_script":
                changes = {"script": body["script"]}
                if body.get("note") is not None:
                    changes["note"] = body["note"]
                await store.update(slug, changes)
            case "new_check":
                await store.create(
                    {**body, "kind": "check", "slug": slug, "enabled": True}, created_by="llm"
                )
            case "schedule":
                await store.update(
                    slug, {"interval_s": body.get("interval_s"), "cron": body.get("cron")}
                )
            case "disable":
                await store.update(slug, {"enabled": False})
        await self.app.jobs_changed()
