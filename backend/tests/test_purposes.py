"""The purposes of the LLM calls: every purpose the app's code writes is named in
`tracing.scope.Purpose` (the frontend's `PURPOSE_LABEL` gives each a label), and each named one
is written somewhere. The code is read, not run."""

from __future__ import annotations

import ast
from pathlib import Path

import ai_server_monitor
from ai_server_monitor.tracing.scope import PURPOSES

PACKAGE = Path(ai_server_monitor.__file__).parent


def written_purposes() -> dict[str, list[str]]:
    """Each purpose string the code sets, with where: the first argument of `trace_scope` and
    `scoped_iter`'s `purpose`, and a `"purpose": "..."` entry of a dict (a run's `trace`)."""
    found: dict[str, list[str]] = {}

    def add(node: ast.AST, path: Path) -> None:
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            where = f"{path.relative_to(PACKAGE)}:{node.lineno}"
            found.setdefault(node.value, []).append(where)

    for path in sorted(PACKAGE.rglob("*.py")):
        for node in ast.walk(ast.parse(path.read_text("utf-8"))):
            if isinstance(node, ast.Call):
                name = getattr(node.func, "id", getattr(node.func, "attr", ""))
                if name == "trace_scope" and node.args:
                    add(node.args[0], path)
                if name == "scoped_iter" and len(node.args) > 1:
                    add(node.args[1], path)
                if name in ("trace_scope", "scoped_iter"):
                    for kw in node.keywords:
                        if kw.arg == "purpose":
                            add(kw.value, path)
            elif isinstance(node, ast.Dict):
                for key, value in zip(node.keys, node.values, strict=True):
                    if isinstance(key, ast.Constant) and key.value == "purpose":
                        add(value, path)
    return found


def test_every_purpose_the_code_writes_is_named() -> None:
    found = written_purposes()
    unnamed = {p: where for p, where in found.items() if p not in PURPOSES}
    assert not unnamed, f"purposes missing from tracing.scope.Purpose: {unnamed}"
    # "other" is the scope's default (a call made outside any scope); the rest are set by name
    assert set(PURPOSES) - {"other"} <= set(found), set(PURPOSES) - set(found)
