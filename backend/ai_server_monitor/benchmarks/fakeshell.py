"""The fake server's shell: what `bash` runs in a benchmark instead of the host's.

Commands never reach a real shell or the real host. A small interpreter understands what the
models write for read-only checks: pipelines, `&&` / `||` / `;`, `$(...)` and backticks,
`$VAR`, `for x in ...; do ...; done`, quotes and the usual redirects to /dev/null. The
programs a server would have (`docker`, `df`, `journalctl`, ...) answer from the world file
(`scenarios/world.yaml`: invented names and numbers only); text tools (`grep`, `head`, `sort`, ...)
are implemented here. Anything else fails the way bash does ("command not found").
"""

from __future__ import annotations

import re
import shlex
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from ..agent.output import HeadTail
from ..agent.shell import ScriptRun, ShellResult

SCENARIOS = Path(__file__).parent / "scenarios"
WORLD_FILE = SCENARIOS / "world.yaml"
_REDIRECTS = re.compile(r"\s*(?:2>&1|&>\s*/dev/null|\d?>\s*/dev/null)")
_VAR = re.compile(r"\$(?:\{(\w+)\}|(\w+))")
_NAME = re.compile(r"^[A-Za-z_]\w*$")


@dataclass
class Reply:
    """One answer of a program: it fits a call that has all `args` (a `~text` entry: some
    argument contains `text`); of several that fit, the one with most `args` answers."""

    args: list[str]
    output: str
    exit: int = 0


@dataclass
class World:
    """The invented server (loaded from a world file)."""

    host: str
    os: str
    now: str
    files: dict[str, str] = field(default_factory=dict)
    programs: dict[str, list[Reply]] = field(default_factory=dict)

    @classmethod
    def load(cls, path: Path = WORLD_FILE) -> World:
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
        programs = {
            name: [
                Reply(
                    [str(a) for a in r.get("args") or []], str(r["output"]), int(r.get("exit", 0))
                )
                for r in replies
            ]
            for name, replies in (raw.get("programs") or {}).items()
        }
        return cls(
            host=raw["host"],
            os=raw["os"],
            now=raw["now"],
            files={k: str(v) for k, v in (raw.get("files") or {}).items()},
            programs=programs,
        )

    def host_files(self) -> dict[str, str]:
        """What `etc/hostname` and `etc/os-release` of the fake host root say."""
        return {
            "etc/hostname": self.host + "\n",
            "etc/os-release": f'PRETTY_NAME="{self.os}"\n',
        }


class ShellError(Exception):
    """The command line cannot be run; the message is what bash would print."""

    def __init__(self, message: str, code: int = 2):
        super().__init__(message)
        self.code = code


class FakeShell:
    """Looks like `agent.shell.HostShell` to everything that runs commands."""

    available = True
    isolated = False
    read_all = False

    def __init__(self, world: World, root: Path | None = None):
        self.world = world
        self.root = root or Path("/")
        self.docker_host = None
        self.commands: list[str] = []
        """Every command line run so far (the checks of a scenario read it)."""

    def missing_tools(self) -> list[str]:
        return []

    async def run(
        self,
        command: str,
        *,
        timeout_s: float,
        max_chars: int | None = None,
        stdin: bytes | None = None,
    ) -> ShellResult:
        self.commands.append(command)
        started = time.monotonic()
        try:
            text, code = _Run(self.world, (stdin or b"").decode(errors="replace")).script(command)
        except ShellError as exc:
            text, code = f"bash: {exc}\n", exc.code
        if max_chars is None:
            sink = HeadTail(len(text.encode()), 0)
        else:
            sink = HeadTail(max_chars * 35 // 100, max_chars * 65 // 100)
        sink.feed(text.encode())
        return ShellResult(
            exit_code=code,
            output=sink.render(),
            duration_s=round(time.monotonic() - started, 2),
            output_bytes=sink.total,
        )

    async def run_script(self, script: str, env: dict[str, str], timeout_s: float) -> ScriptRun:
        """A summary in a benchmark may Test-run a script (`check_test`): the invented server
        runs none, and says so the way the sandbox reports its own failures."""
        return ScriptRun(None, "", 0, False, 0.0, "the benchmark's invented server runs no scripts")


# --------------------------------------------------------------------------- the interpreter


def _split_top(text: str, separators: tuple[str, ...]) -> list[tuple[str, str]]:
    """`text` cut at the separators that are outside quotes, `$(...)`, backticks and a
    for-loop; each piece comes with the separator that ended it ("" for the last)."""
    pieces: list[tuple[str, str]] = []
    start, i, depth, quote, loops = 0, 0, 0, "", 0
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == quote:
                quote = ""
            elif ch == "\\" and quote == '"':
                i += 1
        elif ch in "'\"`":
            quote = ch
        elif ch == "\\":
            i += 1
        elif ch == "(" and text[i - 1 : i] == "$":
            depth += 1
        elif ch == ")" and depth:
            depth -= 1
        elif not depth:
            # `for` opens a loop only where a statement starts, `done` closes one
            word = None
            if not loops and not text[start:i].strip():
                word = re.match(r"for\b", text[i:])
            elif loops and text[i - 1 : i] in " ;\n" and re.match(r"done\b", text[i:]):
                word = re.match(r"done\b", text[i:])
            if word:
                loops += 1 if word.group(0) == "for" else -1
                i += len(word.group(0))
                continue
            if not loops:
                sep = next((s for s in separators if text.startswith(s, i)), "")
                # a single `|` must not cut `||`, nor `&` `&&`
                if sep == "|" and text.startswith("||", i):
                    sep = ""
                if sep:
                    pieces.append((text[start:i], sep))
                    i += len(sep)
                    start = i
                    continue
        i += 1
    pieces.append((text[start:], ""))
    return [(p.strip(), s) for p, s in pieces if p.strip() or s]


class _Run:
    def __init__(self, world: World, stdin: str = ""):
        self.world = world
        self.stdin = stdin
        """What the script's stdin holds: the first stage of each command line reads it."""
        self.env: dict[str, str] = {"HOSTNAME": world.host, "HOME": "/root", "USER": "root"}
        self.status = 0
        self.depth = 0

    def script(self, text: str) -> tuple[str, int]:
        out: list[str] = []
        previous = ""
        for part, sep in _split_top(text, ("&&", "||", ";", "\n")):
            run = (
                previous == ""
                or previous in (";", "\n")
                or (previous == "&&" and self.status == 0)
                or (previous == "||" and self.status != 0)
            )
            if run and part:
                out.append(self.statement(part))
            previous = sep
        return "".join(out), self.status

    def statement(self, text: str) -> str:
        if re.match(r"for\b", text):
            return self.loop(text)
        if re.match(r"(while|until|if|case|function)\b", text) or text.startswith("{"):
            raise ShellError(f"line 1: `{text.split()[0]}` is not supported here", 2)
        stages = [p for p, _ in _split_top(text, ("|",))]
        data = self.stdin
        for stage in stages:
            data = self.simple(stage, data)
        return data

    def loop(self, text: str) -> str:
        found = re.fullmatch(r"for\s+(\w+)\s+in\s+(.*?)\s*;?\s*do\s+(.*?)\s*;?\s*done", text, re.S)
        if found is None:
            raise ShellError("syntax error near `for`", 2)
        name, items, body = found.groups()
        out = []
        for value in shlex.split(self.expand(items)):
            self.env[name] = value
            out.append(self.script(body)[0])
        return "".join(out)

    def expand(self, text: str) -> str:
        """`$(...)`, backticks and `$VAR` outside single quotes."""
        out, i, quote = [], 0, ""
        while i < len(text):
            ch = text[i]
            if quote == "'":
                quote = "" if ch == "'" else quote
                out.append(ch)
            elif ch == "'" and not quote:
                quote = "'"
                out.append(ch)
            elif ch == '"':
                quote = "" if quote == '"' else '"'
                out.append(ch)
            elif text.startswith("$(", i):
                end = self.closing(text, i + 1)
                out.append(self.substitute(text[i + 2 : end], quote == '"'))
                i = end
            elif ch == "`":
                end = text.find("`", i + 1)
                if end < 0:
                    raise ShellError("unexpected EOF while looking for matching ``'", 2)
                out.append(self.substitute(text[i + 1 : end], quote == '"'))
                i = end
            elif ch == "$":
                match = _VAR.match(text, i)
                if match:
                    out.append(self.env.get(match.group(1) or match.group(2), ""))
                    i = match.end() - 1
                else:
                    out.append(ch)
            else:
                out.append(ch)
            i += 1
        return "".join(out)

    @staticmethod
    def closing(text: str, i: int) -> int:
        depth = 0
        for j in range(i, len(text)):
            if text[j] == "(":
                depth += 1
            elif text[j] == ")":
                depth -= 1
                if depth == 0:
                    return j
        raise ShellError("unexpected EOF while looking for matching `)'", 2)

    def substitute(self, inner: str, quoted: bool = False) -> str:
        """What a command substitution prints, made safe to split again (inside double
        quotes: escaped instead)."""
        self.depth += 1
        if self.depth > 8:
            raise ShellError("command substitutions nest too deep", 2)
        try:
            saved = self.status
            output = self.script(inner)[0]
            self.status = saved
        finally:
            self.depth -= 1
        output = output.rstrip("\n")
        if quoted:
            return re.sub(r'([\\"$`])', r"\\\1", output)
        # unquoted, bash splits the result into words
        return " ".join(shlex.quote(word) for word in output.split())

    def simple(self, stage: str, stdin: str) -> str:
        text = _REDIRECTS.sub("", self.expand(stage)).strip()
        if re.search(r"(^|\s)>>?\s*\S", text):
            self.status = 1
            return "bash: line 1: cannot write: Read-only file system\n"
        try:
            argv = shlex.split(text)
        except ValueError as exc:
            raise ShellError(f"line 1: {exc}", 2) from None
        while argv and "=" in argv[0] and _NAME.match(argv[0].split("=", 1)[0]):
            name, _, value = argv.pop(0).partition("=")
            self.env[name] = value
        if not argv:
            self.status = 0
            return ""
        program, args = argv[0], argv[1:]
        handler = _TEXT_TOOLS.get(program)
        if handler is not None:
            output, self.status = handler(self, args, stdin)
            return output
        replies = self.world.programs.get(program)
        if replies is None:
            self.status = 127
            return f"bash: {program}: command not found\n"
        return self.program(program, replies, args)

    def program(self, name: str, replies: list[Reply], args: list[str]) -> str:
        def has(token: str) -> bool:
            # `~text`: some argument contains it (a --format template, a flag with a value)
            return any(token[1:] in a for a in args) if token.startswith("~") else token in args

        fits = [r for r in replies if all(has(a) for a in r.args)]
        if not fits:
            self.status = 1
            return f"{name}: this server has no answer for: {' '.join(args) or '(no arguments)'}\n"
        best = max(fits, key=lambda r: len(r.args))
        self.status = best.exit
        return best.output


# --------------------------------------------------------------------------- text tools


def _lines(text: str) -> list[str]:
    return text.splitlines()


def _join(lines: list[str]) -> str:
    return "".join(line + "\n" for line in lines)


def _files(run: _Run, names: list[str], stdin: str) -> tuple[str, int]:
    if not names:
        return stdin, 0
    out, code = [], 0
    for name in names:
        if name in run.world.files:
            out.append(run.world.files[name])
        else:
            out.append(f"cat: {name}: No such file or directory\n")
            code = 1
    return "".join(out), code


def _cat(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    return _files(run, [a for a in args if not a.startswith("-")], stdin)


def _echo(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    newline = not (args and args[0] == "-n")
    return " ".join(args[0 if newline else 1 :]) + ("\n" if newline else ""), 0


def _count(args: list[str], default: int = 10) -> tuple[int, list[str]]:
    count, rest, it = default, [], iter(args)
    for arg in it:
        if arg == "-n":
            count = int(next(it, default))
        elif re.fullmatch(r"-\d+", arg):
            count = int(arg[1:])
        elif arg.startswith("-n") and arg[2:].lstrip("+-").isdigit():
            count = int(arg[2:])
        elif not arg.startswith("-"):
            rest.append(arg)
    return count, rest


def _head(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    count, names = _count(args)
    text, code = _files(run, names, stdin)
    return _join(_lines(text)[:count]), code


def _tail(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    count, names = _count(args)
    text, code = _files(run, names, stdin)
    return _join(_lines(text)[-count:] if count else []), code


def _grep(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    flags, words = set(), []
    for arg in args:
        if arg.startswith("-") and len(arg) > 1 and not words:
            flags |= set(arg[1:])
        else:
            words.append(arg)
    if not words:
        return "Usage: grep [OPTION]... PATTERNS [FILE]...\n", 2
    pattern, names = words[0], words[1:]
    text, code = _files(run, names, stdin)
    if code:
        return text, 2
    if "F" in flags:
        pattern = re.escape(pattern)
    if "w" in flags:
        pattern = rf"\b(?:{pattern})\b"
    try:
        found = re.compile(pattern, re.I if "i" in flags else 0)
    except re.error:
        return f"grep: invalid regular expression: {pattern}\n", 2
    picked = [
        (n, line)
        for n, line in enumerate(_lines(text), 1)
        if bool(found.search(line)) != ("v" in flags)
    ]
    if "c" in flags:
        return f"{len(picked)}\n", 0 if picked else 1
    if "o" in flags:
        picked = [(n, m.group(0)) for n, line in picked for m in found.finditer(line)]
    prefix = "n" in flags
    return _join([f"{n}:{line}" if prefix else line for n, line in picked]), 0 if picked else 1


def _wc(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    names = [a for a in args if not a.startswith("-")]
    text, code = _files(run, names, stdin)
    lines, words = len(_lines(text)), len(text.split())
    if "-l" in args:
        return f"{lines}\n", code
    if "-w" in args:
        return f"{words}\n", code
    if "-c" in args:
        return f"{len(text.encode())}\n", code
    return f"{lines} {words} {len(text.encode())}\n", code


def _sort(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    names = [a for a in args if not a.startswith("-")]
    text, code = _files(run, names, stdin)
    lines = _lines(text)
    flags = "".join(a[1:] for a in args if a.startswith("-"))

    def number(line: str) -> float:
        found = re.match(r"\s*(-?\d+(?:\.\d+)?)", line)
        return float(found.group(1)) if found else 0.0

    key: Any = number if "n" in flags or "h" in flags else None
    lines = sorted(lines, key=key, reverse="r" in flags)
    if "u" in flags:
        lines = list(dict.fromkeys(lines))
    return _join(lines), code


def _uniq(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    names = [a for a in args if not a.startswith("-")]
    text, code = _files(run, names, stdin)
    groups: list[list[Any]] = []
    for line in _lines(text):
        if groups and groups[-1][0] == line:
            groups[-1][1] += 1
        else:
            groups.append([line, 1])
    if "-c" in args:
        return _join([f"{n:>7} {line}" for line, n in groups]), code
    return _join([line for line, _ in groups]), code


def _cut(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    delimiter, fields, names, it = "\t", "", [], iter(args)
    for arg in it:
        if arg == "-d":
            delimiter = next(it, "\t")
        elif arg.startswith("-d"):
            delimiter = arg[2:]
        elif arg == "-f":
            fields = next(it, "")
        elif arg.startswith("-f"):
            fields = arg[2:]
        elif not arg.startswith("-"):
            names.append(arg)
    text, code = _files(run, names, stdin)
    wanted = _positions(fields)
    out = []
    for line in _lines(text):
        parts = line.split(delimiter)
        out.append(delimiter.join(parts[i - 1] for i in wanted if i <= len(parts)))
    return _join(out), code


def _positions(spec: str) -> list[int]:
    out: list[int] = []
    for piece in spec.split(","):
        if "-" in piece:
            low, _, high = piece.partition("-")
            out += range(int(low or 1), int(high or 99) + 1)
        elif piece.isdigit():
            out.append(int(piece))
    return out


def _awk(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    """Only `awk [-F sep] '{print $1, $3}'` (optionally with a /regex/ in front)."""
    separator, program, names, it = None, "", [], iter(args)
    for arg in it:
        if arg == "-F":
            separator = next(it, None)
        elif arg.startswith("-F"):
            separator = arg[2:]
        elif not program:
            program = arg
        else:
            names.append(arg)
    found = re.fullmatch(r"\s*(?:/(.*?)/\s*)?\{\s*print\s*(.*?)\s*;?\s*\}\s*", program)
    if found is None:
        raise ShellError("awk: only `{print $N, ...}` programs run in this fake server", 2)
    pattern, fields = found.groups()
    text, code = _files(run, names, stdin)
    out = []
    for line in _lines(text):
        if pattern and not re.search(pattern, line):
            continue
        parts = line.split(separator) if separator else line.split()
        shown = []
        for item in [f.strip() for f in fields.split(",")] if fields else ["$0"]:
            if item == "$0":
                shown.append(line)
            elif item == "$NF":
                shown.append(parts[-1] if parts else "")
            elif re.fullmatch(r"\$\d+", item):
                n = int(item[1:])
                shown.append(parts[n - 1] if n <= len(parts) else "")
            else:
                shown.append(item.strip('"'))
        out.append(" ".join(shown))
    return _join(out), code


def _ls(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    targets = [a for a in args if not a.startswith("-")] or ["/"]
    out, code = [], 0
    for target in targets:
        base = target.rstrip("/") + "/"
        names = sorted(
            {p[len(base) :].split("/", 1)[0] for p in run.world.files if p.startswith(base)}
        )
        if target in run.world.files:
            out.append(target + "\n")
        elif names:
            out.append(("\n".join(names)) + "\n")
        else:
            out.append(f"ls: cannot access '{target}': No such file or directory\n")
            code = 2
    return "".join(out), code


def _date(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    return run.world.now + "\n", 0


def _hostname(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    return run.world.host + "\n", 0


def _plain(text: str) -> Any:
    return lambda run, args, stdin: (text, 0)


def _noop(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    return "", 0


def _false(run: _Run, args: list[str], stdin: str) -> tuple[str, int]:
    return "", 1


_TEXT_TOOLS: dict[str, Any] = {
    "cat": _cat,
    "echo": _echo,
    "head": _head,
    "tail": _tail,
    "grep": _grep,
    "egrep": lambda run, args, stdin: _grep(run, ["-E", *args], stdin),
    "fgrep": lambda run, args, stdin: _grep(run, ["-F", *args], stdin),
    "wc": _wc,
    "sort": _sort,
    "uniq": _uniq,
    "cut": _cut,
    "awk": _awk,
    "ls": _ls,
    "date": _date,
    "hostname": _hostname,
    "whoami": _plain("root\n"),
    "pwd": _plain("/root\n"),
    "true": _noop,
    "false": _false,
    "sleep": _noop,
    "cd": _noop,
}
