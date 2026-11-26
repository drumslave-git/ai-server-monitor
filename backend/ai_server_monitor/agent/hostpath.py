"""The path the model's shell sees for a file of the app.

The `bash` tool chroots into the host root (`/host`, the host's `/` mounted read-only) when the
app runs as root in a container, so a file the app stores under its data directory (`/data`, a
bind mount) has another path there. It is found from `/proc/self/mountinfo` (see proc(5)): the
mount that holds the file, its device and the part of that device it shows, and the mount of the
same device under the host root that shows the file too. Every answer is checked: the file
and the host root's path to it must be the same inode, else there is no path (a named volume, a
tmpfs, a data directory the host root does not show).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from .shell import HostShell

MOUNTINFO = Path("/proc/self/mountinfo")
_OCTAL = re.compile(r"\\([0-7]{3})")


@dataclass(frozen=True)
class Mount:
    device: str
    """`major:minor`."""
    root: str
    """The directory of the filesystem this mount shows."""
    point: str
    """Where it is mounted, in this process's view."""


def _unescape(field: str) -> str:
    return _OCTAL.sub(lambda m: chr(int(m.group(1), 8)), field)


def parse_mountinfo(text: str) -> list[Mount]:
    """The mounts of a mountinfo file (lines that do not parse are skipped)."""
    mounts = []
    for line in text.splitlines():
        fields = line.split()
        if len(fields) < 7 or "-" not in fields[6:]:
            continue
        mounts.append(Mount(fields[2], _unescape(fields[3]), _unescape(fields[4])))
    return mounts


def _within(path: str, base: str) -> str | None:
    """`path` relative to `base` ('' for the same), None when it is not inside."""
    if base == "/":
        return path.lstrip("/")
    if path == base:
        return ""
    return path[len(base) + 1 :] if path.startswith(base + "/") else None


def host_paths_of(path: str, host_root: str, mounts: list[Mount]) -> list[str]:
    """The paths `path` may have under the host root, judging by the mounts alone (shortest
    first): one for every mount of the same filesystem under the host root that shows it."""
    holding = [(m, rel) for m in mounts if (rel := _within(path, m.point)) is not None]
    if not holding:
        return []
    mount, rel = max(holding, key=lambda item: len(item[0].point))
    on_device = str(PurePosixPath(mount.root, rel))  # where the file is on its filesystem
    found = set()
    for other in mounts:
        under = _within(other.point, host_root)
        inside = _within(on_device, other.root)
        if other.device == mount.device and under is not None and inside is not None:
            found.add("/" + str(PurePosixPath(under, inside)).lstrip("/"))
    return sorted(found, key=lambda p: (len(p), p))


def same_file(a: Path, b: Path) -> bool:
    try:
        sa, sb = a.stat(), b.stat()
    except OSError:
        return False
    return (sa.st_dev, sa.st_ino) == (sb.st_dev, sb.st_ino)


def shell_path(shell: HostShell, path: Path, *, mountinfo: Path = MOUNTINFO) -> str | None:
    """The path of the existing file `path` as the shell sees it; None when it cannot see it
    (no shell on this platform, or the file is not on a filesystem the host root shows)."""
    if not shell.available:
        return None
    real = path.resolve()
    if not shell.isolated or shell.root == Path("/"):
        return str(real)
    try:
        mounts = parse_mountinfo(mountinfo.read_text(encoding="utf-8"))
    except OSError:
        return None
    root = str(shell.root).rstrip("/") or "/"
    for candidate in host_paths_of(str(real), root, mounts):
        if same_file(real, Path(root, candidate.lstrip("/"))):
            return candidate
    return None


__all__ = ["Mount", "host_paths_of", "parse_mountinfo", "same_file", "shell_path"]
