"""The path the model's shell sees for a stored file (agent/hostpath.py), judged from invented
mountinfo text (the real thing was proven in a Linux container)."""

from __future__ import annotations

import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from ai_server_monitor.agent import hostpath
from ai_server_monitor.agent.hostpath import (
    Mount,
    host_paths_of,
    parse_mountinfo,
    same_file,
    shell_path,
)

# An invented container: the data folder is a bind mount of /srv/asm on the host's disk (8:1),
# and the host's whole disk is mounted read-only at /host.
MOUNTINFO = r"""
24 1 0:21 / / rw,relatime - overlay overlay rw,lowerdir=/x
31 24 8:1 /srv/asm /data rw,relatime master:1 - ext4 /dev/sda1 rw
32 24 8:1 / /host ro,relatime master:1 - ext4 /dev/sda1 rw
33 24 0:40 / /host/proc ro,nosuid - proc proc rw
34 24 8:1 /srv/with\040space /spaced rw,relatime - ext4 /dev/sda1 rw
35 24 0:50 / /vol rw,relatime - tmpfs tmpfs rw
garbage line
"""


def test_parse_reads_device_root_and_mount_point_and_skips_garbage() -> None:
    mounts = parse_mountinfo(MOUNTINFO)
    assert Mount("8:1", "/srv/asm", "/data") in mounts
    assert Mount("8:1", "/srv/with space", "/spaced") in mounts  # \040 is a space
    assert len(mounts) == 6


def test_a_bind_mount_is_found_again_under_the_host_root() -> None:
    mounts = parse_mountinfo(MOUNTINFO)
    found = host_paths_of("/data/attachments/s/a/f.txt", "/host", mounts)
    assert found[0] == "/srv/asm/attachments/s/a/f.txt"
    assert host_paths_of("/spaced/x", "/host", mounts)[0] == "/srv/with space/x"


def test_a_filesystem_the_host_root_does_not_show_has_no_path() -> None:
    mounts = parse_mountinfo(MOUNTINFO)
    assert host_paths_of("/vol/x", "/host", mounts) == []  # a tmpfs of its own
    assert host_paths_of("/nowhere/x", "/host", mounts) == []  # the container's own root


def test_a_path_in_no_mount_has_no_candidates() -> None:
    assert host_paths_of("/data/x", "/host", []) == []


def test_a_host_root_of_slash_keeps_the_path_as_it_is() -> None:
    mounts = parse_mountinfo("1 0 8:1 / / rw - ext4 /dev/sda1 rw\n")
    assert host_paths_of("/data/x", "/", mounts) == ["/data/x"]


def test_same_file_compares_device_and_inode(tmp_path: Path) -> None:
    a = tmp_path / "a"
    a.write_text("x")
    (tmp_path / "b").write_text("x")
    assert same_file(a, a) and not same_file(a, tmp_path / "b")
    assert not same_file(a, tmp_path / "missing")


def shell(*, available: bool = True, isolated: bool = True, root: str = "/host") -> Any:
    return SimpleNamespace(available=available, isolated=isolated, root=Path(root))


def test_no_shell_no_path(tmp_path: Path) -> None:
    assert shell_path(shell(available=False), tmp_path) is None


def test_a_shell_that_is_not_isolated_sees_the_real_path(tmp_path: Path) -> None:
    assert shell_path(shell(isolated=False), tmp_path) == str(tmp_path.resolve())
    assert shell_path(shell(root="/"), tmp_path) == str(tmp_path.resolve())


@pytest.mark.skipif(os.name != "posix", reason="mountinfo paths are POSIX paths")
def test_an_isolated_shell_needs_the_same_inode_under_its_root(tmp_path: Path) -> None:
    # The folder the mounts name under the "host root" is the very file (a hard link), so the
    # inode check passes; once it is another file, the answer of the mounts is not believed.
    data = tmp_path / "data"
    data.mkdir()
    (data / "f").write_text("x")
    host = tmp_path / "host"
    (host / "srv" / "asm").mkdir(parents=True)
    info = tmp_path / "mountinfo"
    info.write_text(
        f"1 0 8:1 /srv/asm {data.resolve().as_posix()} rw - ext4 /dev/sda1 rw\n"
        f"2 0 8:1 / {host.resolve().as_posix()} ro - ext4 x rw\n"
    )
    root = host.resolve().as_posix()
    assert shell_path(shell(root=root), data / "f", mountinfo=info) is None  # not there yet
    (host / "srv" / "asm" / "f").hardlink_to(data / "f")
    assert shell_path(shell(root=root), data / "f", mountinfo=info) == "/srv/asm/f"
    (host / "srv" / "asm" / "f").unlink()
    (host / "srv" / "asm" / "f").write_text("x")  # same text, another file
    assert shell_path(shell(root=root), data / "f", mountinfo=info) is None


def test_an_unreadable_mountinfo_gives_no_path(tmp_path: Path) -> None:
    assert shell_path(shell(), tmp_path, mountinfo=tmp_path / "missing") is None


def test_the_default_mountinfo_is_the_procfs_one() -> None:
    assert Path("/proc/self/mountinfo") == hostpath.MOUNTINFO


@pytest.mark.parametrize("line", ["", "1 2 3", "1 2 3:4 / /x rw no-separator"])
def test_short_or_unseparated_lines_are_skipped(line: str) -> None:
    assert parse_mountinfo(line) == []
