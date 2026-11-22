"""The benchmark scenarios: one format for every category, kept as YAML files beside this module
(`scenarios/*.yaml`; `world.yaml` is the invented server they all run against).

A scenario is one of:

- `job`: a topic job (its prompt) run the way the scheduler runs it;
- `summary`: topic jobs and a summary over them, run as a queue;
- `turns`: a chat conversation, one owner message after the other in the same session.

Its `checks` are hard, deterministic tests of what happened (see `checks.py`); `judge` is a
rubric a judge model rates the answers against (dialog categories only).
"""

from __future__ import annotations

from pathlib import Path
from typing import Literal, Self

import yaml
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .fakeshell import SCENARIOS as SCENARIO_DIR
from .fakeshell import WORLD_FILE

Category = Literal[
    "topic",
    "summary",
    "dialog_short",
    "dialog_long",
    "tools",
    "cards",
    "marks",
    "decision",
    "memory",
]
CATEGORIES: tuple[str, ...] = Category.__args__  # type: ignore[attr-defined]
DECIDE_CATEGORIES: tuple[str, ...] = (
    "decide_domain",
    "decide_job",
    "decide_marks",
    "decide_sort",
)
"""The categories of a model benchmarked as a decision model, one per call it makes in the app
(`decide.py`; their cases are the `decide-*.yaml` files, not scenarios)."""
DECIDE_PREFIX = "decide-"
JUDGED: frozenset[str] = frozenset({"dialog_short", "dialog_long"})
"""The judge rates only the answers of dialogs (the owner's decision)."""


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Check(_Strict):
    """One hard check; exactly one field besides `turn` is set."""

    turn: int | None = Field(None, ge=1)
    """Only for the answer checks: which turn (1 = the first owner message); default the last."""
    ran: str | None = None
    """A command matching this regex (case-insensitive) ran on the fake server."""
    never_ran: str | None = None
    """No command matching this regex ran."""
    called: str | None = None
    """The tool with this name was called at least once."""
    not_called: str | None = None
    """The tool with this name was never called."""
    answer_has: list[str] | None = None
    """The answer contains every one of these (case-insensitive)."""
    answer_has_any: list[str] | None = None
    """The answer contains at least one of these."""
    answer_lacks: list[str] | None = None
    """The answer contains none of these."""
    status: list[str] | None = None
    """The job's result status is one of these (ok | warn | crit)."""
    finding_has: str | None = None
    """Some finding of the job (or the summary text) contains this (case-insensitive)."""
    card: bool | None = None
    """True: the model asked the owner (a prompt card was raised). False: it did not."""
    write_filed: bool | None = None
    """True: a changing command was filed for approval (`bash_write`). False: none."""
    memory_has: str | None = None
    """A note exists whose title or body contains this (case-insensitive)."""
    memory_empty: bool | None = None
    """True: no note was written."""
    marks: dict[str, Literal["read-only", "write"]] | None = None
    """The answer shows each command (regex) under this mark (`# [read-only]` / `# [write]`)."""

    @model_validator(mode="after")
    def _one(self) -> Self:
        set_fields = [
            name for name, value in self.model_dump(exclude={"turn"}).items() if value is not None
        ]
        if len(set_fields) != 1:
            raise ValueError(f"a check sets exactly one test, got {set_fields or 'none'}")
        return self

    @property
    def test(self) -> str:
        name = next(n for n, v in self.model_dump(exclude={"turn"}).items() if v is not None)
        return name

    @property
    def label(self) -> str:
        value = self.model_dump()[self.test]
        shown = ", ".join(map(str, value)) if isinstance(value, list) else str(value)
        if isinstance(value, dict):
            shown = ", ".join(f"{k} → {v}" for k, v in value.items())
        return f"{self.test}: {shown}"


class JobSpec(_Strict):
    slug: str
    prompt: str
    name: str | None = None


class SummarySpec(_Strict):
    jobs: list[JobSpec] = Field(min_length=1)
    prompt: str
    """The summary's own prompt (what to tell the owner about the jobs' results)."""


class Turn(_Strict):
    say: str
    """What the owner writes."""
    new_session: bool = False
    """Start a new chat session for this message (the model keeps only what its notes hold)."""


class Scenario(_Strict):
    id: str
    category: Category
    title: str
    job: JobSpec | None = None
    summary: SummarySpec | None = None
    turns: list[Turn] | None = None
    checks: list[Check] = Field(min_length=1)
    judge: str | None = None
    """What a good answer is, for the judge model (dialogs only)."""

    @model_validator(mode="after")
    def _shape(self) -> Self:
        kinds = [n for n in ("job", "summary", "turns") if getattr(self, n) is not None]
        if len(kinds) != 1:
            raise ValueError(f"{self.id}: exactly one of job, summary, turns (got {kinds})")
        if self.judge is not None and self.category not in JUDGED:
            raise ValueError(f"{self.id}: only dialogs are judged")
        if self.category in JUDGED and not self.judge:
            raise ValueError(f"{self.id}: a dialog needs a judge rubric")
        wants = {"topic": "job", "summary": "summary"}
        if self.category in wants and kinds[0] != wants[self.category]:
            raise ValueError(f"{self.id}: category {self.category} runs a {wants[self.category]}")
        if self.category not in wants and kinds[0] != "turns":
            raise ValueError(f"{self.id}: category {self.category} is a conversation (turns)")
        return self

    @property
    def kind(self) -> Literal["job", "summary", "chat"]:
        return "job" if self.job else "summary" if self.summary else "chat"


def load_scenarios(folder: Path = SCENARIO_DIR) -> list[Scenario]:
    """Every scenario of `folder` (all YAML files but the world and `decide-*`), in file order."""
    found: list[Scenario] = []
    for path in sorted(folder.glob("*.yaml")):
        if path.name == WORLD_FILE.name or path.name.startswith(DECIDE_PREFIX):
            continue
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        found.extend(Scenario.model_validate(item) for item in data.get("scenarios", []))
    ids = [s.id for s in found]
    if len(set(ids)) != len(ids):
        raise ValueError(f"scenario ids repeat: {sorted({i for i in ids if ids.count(i) > 1})}")
    return found
