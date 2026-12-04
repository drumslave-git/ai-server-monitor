"""The gallery: the example checks and summaries shipped with the app.

The gallery is read-only. Adding an example gives the owner their own copy (a row in `jobs`
that records the example's slug and content hash); a copy whose example has since changed
shows "newer version in the gallery". On the first start (a fresh install, or the upgrade
from prompt jobs) every example with `seed` is copied once; after that the owner may change
or delete the copies and they never come back on their own.

A check's script is a file in `scripts/`, a summary's instructions a file in `prompts/`, both
read as UTF-8 text. The scripts follow the format the check runner parses: a shebang line,
`# param` / `# secret` declarations, and Nagios plugin output (exit code, status line, long
text with `CRITICAL:` / `WARNING:` / `INFO:` findings, performance data)."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from importlib import resources
from typing import Literal

MINUTE = 60
HOUR = 3600

Kind = Literal["check", "summary"]
Notify = Literal["always", "changed", "warn_crit", "never"]


@dataclass(frozen=True)
class Example:
    slug: str
    name: str
    kind: Kind
    text: str
    """A check's script, or a summary's instructions."""
    note: str = ""
    """A check's note on how the LLM should read its output (optional)."""
    interval_s: int | None = None
    cron: str | None = None
    notify: Notify = "never"
    """Telegram, set on the copy when it is made."""
    members: tuple[str, ...] = ()
    """A summary's member checks."""
    seed: bool = True
    """Copied to the owner's jobs on the first start."""

    @property
    def content_hash(self) -> str:
        """What "newer version in the gallery" compares: the text and the note, not the
        schedule, notify or members (those are the owner's once copied)."""
        return hashlib.sha256(f"{self.text}\0{self.note}".encode()).hexdigest()


def _read(folder: str, name: str) -> str:
    return resources.files(__name__).joinpath(folder, name).read_text(encoding="utf-8")


def _check(
    slug: str,
    name: str,
    script: str,
    *,
    note: str = "",
    interval_s: int | None = None,
    cron: str | None = None,
) -> Example:
    return Example(
        slug=slug,
        name=name,
        kind="check",
        text=_read("scripts", script),
        note=note,
        interval_s=interval_s,
        cron=cron,
    )


CHECKS: tuple[Example, ...] = (
    _check("resources:load", "Resources: load", "resources_load.sh", interval_s=MINUTE),
    _check("resources:gpu", "Resources: GPU", "resources_gpu.sh", interval_s=MINUTE),
    _check("docker:status", "Docker: status", "docker_status.sh", interval_s=5 * MINUTE),
    _check("docker:resources", "Docker: resources", "docker_resources.sh", interval_s=5 * MINUTE),
    _check("systemd:failed", "Systemd: failed units", "systemd_failed.sh", interval_s=5 * MINUTE),
    _check("docker:issues", "Docker: issues", "docker_issues.sh", interval_s=15 * MINUTE),
    _check(
        "journal:errors",
        "Journal: errors",
        "journal_errors.sh",
        note=(
            "Counts are for the check window; the evidence lines are the latest messages, "
            "not all of them."
        ),
        interval_s=15 * MINUTE,
    ),
    _check("journal:kernel", "Journal: kernel", "journal_kernel.sh", interval_s=15 * MINUTE),
    _check("journal:auth", "Journal: logins", "journal_auth.sh", interval_s=15 * MINUTE),
    _check(
        "storage:usage",
        "Storage: usage",
        "storage_usage.sh",
        note=(
            "The performance data hold the percent used per mount point; the biggest "
            "directories are listed only for a mount at the warning level or above."
        ),
        interval_s=15 * MINUTE,
    ),
    _check("systemd:timers", "Systemd: timers", "systemd_timers.sh", interval_s=HOUR),
    _check("updates:packages", "Updates: packages", "updates_packages.sh", cron="0 5 * * *"),
    _check("updates:reboot", "Updates: reboot", "updates_reboot.sh", cron="0 5 * * *"),
    _check(
        "docker:updates",
        "Docker: image updates",
        "docker_updates.py",
        note=(
            "A newer image is only INFO; a WARNING line is an image the registry could "
            "not be asked about."
        ),
        cron="0 5 * * *",
    ),
)

DAILY_ONLY = ("updates:packages", "updates:reboot", "docker:updates")
"""The checks only the Daily reads (they change slowly); Health, hourly, reads the others."""

DAILY = (*DAILY_ONLY, "docker:status", "docker:resources")

SUMMARIES: tuple[Example, ...] = (
    Example(
        slug="summary:health",
        name="Health",
        kind="summary",
        text=_read("prompts", "summary.md"),
        interval_s=HOUR,
        notify="changed",
        members=tuple(c.slug for c in CHECKS if c.slug not in DAILY_ONLY),
    ),
    Example(
        slug="summary:daily",
        name="Daily",
        kind="summary",
        text=_read("prompts", "summary.md"),
        cron="0 6 * * *",
        notify="changed",
        members=DAILY,
    ),
)

EXAMPLES: tuple[Example, ...] = CHECKS + SUMMARIES

BY_SLUG: dict[str, Example] = {e.slug: e for e in EXAMPLES}
