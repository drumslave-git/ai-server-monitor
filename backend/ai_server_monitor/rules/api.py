"""HTTP API of the rules."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Request, Response

from ..context import AppContext
from .schemas import (
    FiringList,
    Rule,
    RuleCreate,
    RuleError,
    RuleList,
    RuleTest,
    RuleTestResult,
    RuleUpdate,
)

router = APIRouter()


def _ctx(request: Request) -> AppContext:
    return request.app.state.ctx


def _refused(status: int, field: str, message: str) -> HTTPException:
    """A refusal about one field of the body, in the form of FastAPI's validation errors (its
    `loc`), so the rule editor shows it under that field: the check, or the name."""
    return HTTPException(
        status_code=status,
        detail=[{"loc": ["body", field], "msg": message, "type": "value_error"}],
    )


async def _require_check(ctx: AppContext, slug: str) -> None:
    job = await ctx.jobs.store.get(slug)
    if job is None or job["kind"] != "check":
        raise _refused(422, "check_slug", f"no check {slug!r}")


async def _rule(ctx: AppContext, rule_id: int) -> dict[str, Any]:
    rule = await ctx.rules.store.get(rule_id)
    if rule is None:
        raise HTTPException(status_code=404, detail=f"no rule {rule_id}")
    return rule


@router.get("/api/rules")
async def list_rules(request: Request, check: str | None = None) -> RuleList:
    """The rules (of `check`, or all) by check and name, each with its last firing."""
    rules = await _ctx(request).rules.store.list(check)
    return RuleList.model_validate({"rules": rules})


@router.get("/api/rules/firings")
async def list_firings(
    request: Request,
    rule: int | None = None,
    check: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,  # as the action log (actions/api.py)
) -> FiringList:
    """The rules' firings, newest first (of `rule` / `check` when given)."""
    firings = await _ctx(request).rules.store.firings(rule=rule, check=check, limit=limit)
    return FiringList.model_validate({"firings": firings})


@router.post("/api/rules/test")
async def try_rule(request: Request, body: RuleTest) -> RuleTestResult:
    """The editor's "Test": the rule as written against a stored run of its check (its last
    run as the check's page shows it unless `run_id` is given). Shows what each condition read
    and what each action would send; nothing runs and nothing is saved."""
    ctx = _ctx(request)
    await _require_check(ctx, body.check_slug)
    data = body.model_dump()
    try:
        result = await ctx.rules.try_rule(
            body.check_slug, data["conditions"], data["actions"], body.run_id
        )
    except RuleError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    return RuleTestResult.model_validate(result)


@router.post("/api/rules", status_code=201)
async def create_rule(request: Request, body: RuleCreate) -> Rule:
    ctx = _ctx(request)
    await _require_check(ctx, body.check_slug)
    try:
        rule_id = await ctx.rules.store.create(body.model_dump())
    except RuleError as exc:  # its name is taken
        raise _refused(409, "name", str(exc)) from None
    return Rule.model_validate(await _rule(ctx, rule_id))


@router.get("/api/rules/{rule_id}")
async def get_rule(request: Request, rule_id: int) -> Rule:
    return Rule.model_validate(await _rule(_ctx(request), rule_id))


@router.patch("/api/rules/{rule_id}")
async def update_rule(request: Request, rule_id: int, body: RuleUpdate) -> Rule:
    """Change the fields given; a firing in flight finishes with the rule as it was."""
    ctx = _ctx(request)
    await _rule(ctx, rule_id)
    changes = body.model_dump(exclude_unset=True)
    for key in ("name", "enabled", "check_slug", "conditions", "actions"):
        if key in changes and changes[key] is None:
            raise HTTPException(status_code=422, detail=f"{key} cannot be empty")
    if "check_slug" in changes:
        await _require_check(ctx, changes["check_slug"])
    if changes:
        try:
            await ctx.rules.store.update(rule_id, changes)
        except RuleError as exc:  # its name is taken
            raise _refused(409, "name", str(exc)) from None
    return Rule.model_validate(await _rule(ctx, rule_id))


@router.delete("/api/rules/{rule_id}", status_code=204)
async def delete_rule(request: Request, rule_id: int) -> Response:
    """Delete the rule and its firings."""
    if not await _ctx(request).rules.store.delete(rule_id):
        raise HTTPException(status_code=404, detail=f"no rule {rule_id}")
    return Response(status_code=204)
