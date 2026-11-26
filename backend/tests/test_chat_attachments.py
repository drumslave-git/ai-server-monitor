"""Files attached to a chat message: the upload route and its refusals, what the model reads,
the stored files (route, deletion, retention), the capabilities of the main model and the
images in the logs. Everything is invented; no real server is reached."""

from __future__ import annotations

import base64
import hashlib
import io
import json
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from pydantic_ai.messages import BinaryContent, ModelRequest, UserPromptPart
from pydantic_ai_harness.compaction._shared import estimate_token_count

from ai_server_monitor.agent.runtime import history_messages
from ai_server_monitor.chat import attachments
from ai_server_monitor.chat.attachments import (
    Refused,
    base_name,
    classify,
    count_lines,
    fence_for,
)
from ai_server_monitor.config import Bootstrap, LLMSettings, Settings
from ai_server_monitor.main import create_app
from ai_server_monitor.tracing.images import hashes_in, redact_images

from .conftest import LLM_URL
from .test_chat import FakeLLM, say

OLLAMA_URL = "http://ollama.test:11434/v1"
UNCONFIGURED = "The LLM is not configured (Settings → Main model)."


def png(color: str = "red", size: int = 4) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (size, size), color).save(out, "PNG")
    return out.getvalue()


def picture(fmt: str) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (4, 4), "blue").save(out, fmt)
    return out.getvalue()


class Backend:
    """The model server: scripted chat replies (FakeLLM) plus Ollama's `/api/show`."""

    def __init__(self, llm: FakeLLM, capabilities: list[str] | None = None):
        self.llm = llm
        self.capabilities = capabilities

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/show":
            if self.capabilities is None:
                return httpx.Response(404, json={"error": "not found"})
            body = {"capabilities": self.capabilities, "parameters": "", "model_info": {}}
            return httpx.Response(200, json=body)
        return self.llm.handler(request)


def make_app(
    bootstrap: Bootstrap,
    llm: FakeLLM,
    *,
    url: str = LLM_URL,
    capabilities: list[str] | None = None,
    llm_settings: dict[str, Any] | None = None,
    configured: bool = True,
) -> Any:
    main = {"base_url": url, "model": "fake", "max_retries": 0, **(llm_settings or {})}
    settings = Settings.model_validate({"llm": main if configured else {}})
    return create_app(
        bootstrap,
        llm_transport=httpx.MockTransport(Backend(llm, capabilities).handler),
        seed_settings=settings,
    )


def events_of(text: str) -> list[dict[str, Any]]:
    out = []
    for frame in text.strip().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in frame.splitlines() if ": " in line)
        out.append({"type": lines["event"], **json.loads(lines["data"])})
    return out


def upload(
    client: TestClient,
    files: list[tuple[str, bytes]],
    message: str = "",
    session_id: str | None = None,
) -> httpx.Response:
    data = {"message": message}
    if session_id:
        data["session_id"] = session_id
    return client.post(
        "/api/chat/upload",
        data=data,
        files=[("files", (name, content, "application/octet-stream")) for name, content in files],
    )


def session_of(response: httpx.Response) -> str:
    assert response.status_code == 200, response.text
    return next(e["session_id"] for e in events_of(response.text) if e["type"] == "session")


def user_messages(client: TestClient, session_id: str) -> list[dict[str, Any]]:
    session = client.get(f"/api/chat/sessions/{session_id}").json()
    return [m for m in session["messages"] if m["role"] == "user"]


@pytest.fixture
def seen_by_shell(monkeypatch: pytest.MonkeyPatch) -> None:
    """The model's shell sees the attachments folder under an invented path."""
    monkeypatch.setattr(attachments, "shell_path", lambda shell, path: "/host-view/data/files")


# --------------------------------------------------------------------------- small parts


def test_base_name_is_the_last_component_of_either_separator() -> None:
    assert base_name("a/b/notes.txt") == "notes.txt"
    assert base_name("C:\\dir\\notes.txt") == "notes.txt"
    assert [base_name(n) for n in ("", ".", "..", "dir/", "x/..")] == ["file"] * 5


def test_lines_are_counted_with_a_last_unterminated_one() -> None:
    assert [count_lines(t) for t in ("", "a", "a\n", "a\nb", "a\nb\n")] == [0, 1, 1, 2, 2]


def test_the_fence_is_longer_than_any_run_of_backticks() -> None:
    assert fence_for("plain") == "```"
    assert fence_for("a ``` b") == "````"
    assert fence_for("`` and ````` here") == "``````"


def test_kind_is_found_by_content_not_by_name() -> None:
    assert classify("not-an-image.txt", png()).kind == "image"  # the name lies
    assert classify("pic.png", b"plain text\n").kind == "text"  # so does this one
    for fmt, mime in (("PNG", "image/png"), ("JPEG", "image/jpeg"), ("GIF", "image/gif")):
        assert classify("x", picture(fmt)).mime == mime
    assert classify("x", picture("WEBP")).mime == "image/webp"
    assert classify("a.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>").kind == "text"
    bom = classify("b.txt", b"\xef\xbb\xbfhello\n")
    assert bom.text == "hello\n" and bom.lines == 1
    assert classify("empty", b"").kind == "text"


def test_other_files_are_refused_with_the_name() -> None:
    with pytest.raises(Refused, match=r"data\.bin: .*neither text"):
        classify("dir/data.bin", b"\xff\xfe\x00\x01\x80")
    with pytest.raises(Refused, match="neither text"):
        classify("scan.tiff", picture("TIFF"))  # an image, but not one of the four


# --------------------------------------------------------------------------- the upload route


def test_small_text_goes_into_the_message_whole(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(say("It has two lines."))
    text = "first\n```\nsecond"
    with TestClient(make_app(bootstrap, llm)) as client:
        sid = session_of(upload(client, [("dir/notes.txt", text.encode())], "what is in it?"))
        [asked] = llm.requests
        size = len(text.encode())
        assert asked["messages"][-1]["content"] == (
            "what is in it?\n\n"
            f"Attached file notes.txt ({size} bytes, 3 lines):\n"
            f"````\n{text}\n````"
        )
        [stored] = user_messages(client, sid)
        assert stored["content"] == "what is in it?"  # the owner's own words only
        [att] = stored["meta"]["attachments"]
        assert (att["name"], att["size"], att["kind"], att["lines"]) == (
            "notes.txt",
            size,
            "text",
            3,
        )
        assert att["delivery"] == "inline" and att["path"] is None and len(att["id"]) == 12
        assert len(att["sha256"]) == 64 and att["mime"] == "text/plain"
        # kept where the contract says
        kept = bootstrap.data_dir / "attachments" / sid / att["id"] / "notes.txt"
        assert kept.read_text() == text
        assert client.get("/api/chat/sessions").json()["items"][0]["title"] == "what is in it?"


def test_a_message_of_only_files_is_titled_with_the_file_names(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(say("ok"), say("again"))
    with TestClient(make_app(bootstrap, llm)) as client:
        sid = session_of(upload(client, [("a.txt", b"x"), ("b.log", b"y")]))
        assert client.get(f"/api/chat/sessions/{sid}").json()["title"] == "a.txt, b.log"
        [asked] = llm.requests
        assert asked["messages"][-1]["content"].startswith("Attached file a.txt (1 bytes, 1 lines)")
        # the stored question has no text but is still replayed in the next turn
        assert upload(client, [("c.txt", b"z")], "more", sid).status_code == 200
        replay = [m["content"] for m in llm.requests[-1]["messages"] if m["role"] == "user"]
        assert replay[0].startswith("Attached file a.txt") and "b.log" in replay[0]
        assert replay[-1].startswith("more\n\nAttached file c.txt")


def test_long_text_is_stored_and_given_to_the_model_as_a_path(
    bootstrap: Bootstrap, seen_by_shell: None
) -> None:
    llm = FakeLLM(say("done"))
    big = ("line of a log file\n" * 100).encode()  # 1900 characters; the limit is 400
    with TestClient(make_app(bootstrap, llm, llm_settings={"context_size": 1000})) as client:
        sid = session_of(upload(client, [("big.log", big)], "look"))
        [stored] = user_messages(client, sid)
        [att] = stored["meta"]["attachments"]
        assert att["delivery"] == "path" and att["lines"] == 100
        assert att["path"] == f"/host-view/data/files/{sid}/{att['id']}/big.log"
        [asked] = llm.requests
        assert asked["messages"][-1]["content"] == (
            "look\n\n"
            "Attached file big.log (1900 bytes, 100 lines) is saved at "
            f"{att['path']}; it is too long to put here, so read the parts you need with the "
            "shell (for example tail, grep, wc, sed -n)."
        )


def test_long_text_the_shell_cannot_see_is_refused(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(attachments, "shell_path", lambda shell, path: None)
    llm = FakeLLM()
    with TestClient(make_app(bootstrap, llm, llm_settings={"context_size": 1000})) as client:
        response = upload(client, [("ok.txt", b"short"), ("big.log", b"x" * 500)])
        assert response.status_code == 422
        detail = response.json()["detail"]
        assert "big.log" in detail and "shell cannot see" in detail and "ok.txt" not in detail
        assert llm.requests == []
        assert client.get("/api/chat/sessions").json()["total"] == 0  # no turn started


def test_an_image_goes_to_the_model_as_an_image_and_comes_back_in_later_turns(
    bootstrap: Bootstrap,
) -> None:
    llm = FakeLLM(say("A red square."), say("Still red."))
    data = png("red")
    with TestClient(make_app(bootstrap, llm, llm_settings={"reads_images": True})) as client:
        sid = session_of(upload(client, [("shot.png", data)], "what colour?"))
        content = llm.requests[0]["messages"][-1]["content"]
        assert content[0] == {
            "type": "text",
            "text": f"what colour?\n\nAttached image shot.png (image/png, {len(data)} bytes):",
        }
        url = content[1]["image_url"]["url"]
        assert url == "data:image/png;base64," + base64.b64encode(data).decode()
        [att] = user_messages(client, sid)[0]["meta"]["attachments"]
        assert att["kind"] == "image" and att["delivery"] == "image" and att["lines"] is None
        # a later turn replays the image from the disk
        again = client.post("/api/chat", json={"message": "again?", "session_id": sid})
        assert again.status_code == 200
        first_user = next(m for m in llm.requests[-1]["messages"] if m["role"] == "user")
        assert first_user["content"][1]["image_url"]["url"] == url


def test_a_file_gone_from_the_disk_is_named_in_a_note(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(say("a"), say("b"))
    with TestClient(make_app(bootstrap, llm)) as client:
        sid = session_of(upload(client, [("gone.txt", b"hello")], "q"))
        for path in (bootstrap.data_dir / "attachments" / sid).rglob("gone.txt"):
            path.unlink()
        client.post("/api/chat", json={"message": "next", "session_id": sid})
        replay = next(m for m in llm.requests[-1]["messages"] if m["role"] == "user")["content"]
        assert "Attached file gone.txt (5 bytes) is no longer stored." in replay


@pytest.mark.parametrize(
    ("files", "needle"),
    [
        ([], "No files"),
        ([("blob.bin", b"\xff\xfe\x00\x80")], "blob.bin: not taken"),
        ([("pic.png", png())], "cannot read images"),  # no Reads images box
    ],
)
def test_refusals_come_before_any_turn(
    bootstrap: Bootstrap, files: list[tuple[str, bytes]], needle: str
) -> None:
    llm = FakeLLM()
    with TestClient(make_app(bootstrap, llm)) as client:
        response = upload(client, files)
        assert response.status_code == 422 and needle in response.json()["detail"]
        assert llm.requests == [] and client.get("/api/chat/sessions").json()["total"] == 0


def test_not_configured_unknown_session_and_a_too_long_message(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap, FakeLLM(), configured=False)) as client:
        response = upload(client, [("a.txt", b"x")])
        assert response.status_code == 409 and response.json()["detail"] == UNCONFIGURED
    with TestClient(make_app(bootstrap, FakeLLM())) as client:
        assert upload(client, [("a.txt", b"x")], session_id="nope").status_code == 404
        assert upload(client, [("a.txt", b"x")], "m" * 4001).status_code == 422


def test_the_json_route_is_unchanged(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(say("hi"))
    with TestClient(make_app(bootstrap, llm)) as client:
        assert client.post("/api/chat", json={"message": "hello"}).status_code == 200
        assert llm.requests[0]["messages"][-1] == {"role": "user", "content": "hello"}


# --------------------------------------------------------------------------- stored files


def test_the_stored_file_is_served_inline_with_its_type(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(say("ok"))
    data = png()
    with TestClient(make_app(bootstrap, llm, llm_settings={"reads_images": True})) as client:
        sid = session_of(
            upload(client, [("тест.png", data), ("page.html", b"<script>x</script>")], "see")
        )
        image, text = user_messages(client, sid)[0]["meta"]["attachments"]
        got = client.get(f"/api/chat/sessions/{sid}/attachments/{image['id']}")
        assert got.status_code == 200 and got.content == data
        assert got.headers["content-type"] == "image/png"
        assert got.headers["x-content-type-options"] == "nosniff"
        disposition = got.headers["content-disposition"]
        assert disposition.startswith('inline; filename="')
        assert "filename*=UTF-8''%D1%82%D0%B5%D1%81%D1%82.png" in disposition
        page = client.get(f"/api/chat/sessions/{sid}/attachments/{text['id']}")
        assert page.headers["content-type"] == "text/plain; charset=utf-8"  # never html
        assert page.text == "<script>x</script>"
        assert client.get(f"/api/chat/sessions/{sid}/attachments/nope").status_code == 404
        assert client.get(f"/api/chat/sessions/other/attachments/{text['id']}").status_code == 404
        for path in (bootstrap.data_dir / "attachments" / sid).rglob("page.html"):
            path.unlink()
        assert client.get(f"/api/chat/sessions/{sid}/attachments/{text['id']}").status_code == 404


def test_deleting_a_chat_deletes_its_files(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(say("a"), say("b"))
    root = bootstrap.data_dir / "attachments"
    with TestClient(make_app(bootstrap, llm)) as client:
        one = session_of(upload(client, [("a.txt", b"1")]))
        two = session_of(upload(client, [("b.txt", b"2")]))
        assert (root / one).is_dir() and (root / two).is_dir()
        assert client.delete(f"/api/chat/sessions/{one}").status_code == 204
        assert not (root / one).exists() and (root / two).is_dir()


def test_retention_removes_the_files_of_chats_that_are_gone(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(say("a"), say("b"))
    root = bootstrap.data_dir / "attachments"
    app = make_app(bootstrap, llm)
    with TestClient(app) as client:
        old = session_of(upload(client, [("a.txt", b"1")]))
        fresh = session_of(upload(client, [("b.txt", b"2")]))
        (root / "orphan" / "x").mkdir(parents=True)  # a folder no chat owns
        (root / "stray.txt").write_text("loose file")
        ctx = app.state.ctx

        async def age() -> None:
            await ctx.db.execute(
                "UPDATE chat_messages SET ts = ts - 99 * 86400 WHERE session_id = ?", (old,)
            )
            await ctx.db.execute(
                "UPDATE chat_sessions SET created = created - 99 * 86400 WHERE id = ?", (old,)
            )

        client.portal.call(age)
        client.portal.call(ctx._prune, timedelta(days=30))
        assert not (root / old).exists() and not (root / "orphan").exists()
        assert not (root / "stray.txt").exists()
        assert (root / fresh).is_dir()
        assert client.get(f"/api/chat/sessions/{old}").status_code == 404


def test_pruning_with_no_attachments_folder_is_fine(tmp_path: Path) -> None:
    assert attachments.remove_orphans(tmp_path, set()) == 0


# --------------------------------------------------------------------------- capabilities


def capabilities(client: TestClient) -> dict[str, Any]:
    response = client.get("/api/chat/capabilities")
    assert response.status_code == 200
    return response.json()


def test_ollama_says_itself_whether_the_model_sees_images(bootstrap: Bootstrap) -> None:
    app = make_app(bootstrap, FakeLLM(), url=OLLAMA_URL, capabilities=["completion", "vision"])
    with TestClient(app) as client:
        body = capabilities(client)
        assert body["images"] is True
        assert "Ollama says" in body["reason"] and "vision" in body["reason"]
    # the box is not used with Ollama
    app = make_app(
        bootstrap,
        FakeLLM(),
        url=OLLAMA_URL,
        capabilities=["completion", "tools"],
        llm_settings={"reads_images": True},
    )
    with TestClient(app) as client:
        body = capabilities(client)
        assert body["images"] is False and "cannot read images" in body["reason"]
        refused = upload(client, [("p.png", png())])
        assert refused.status_code == 422 and "Ollama says" in refused.json()["detail"]


def test_ollama_that_does_not_answer_gives_no_images_and_says_why(bootstrap: Bootstrap) -> None:
    app = make_app(bootstrap, FakeLLM(), url=OLLAMA_URL, capabilities=None)
    with TestClient(app) as client:
        body = capabilities(client)
        assert body["images"] is False and "could not be reached" in body["reason"]


def test_other_servers_use_the_checkbox(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap, FakeLLM())) as client:
        body = capabilities(client)
        assert body["images"] is False and "Reads images" in body["reason"]
    with TestClient(make_app(bootstrap, FakeLLM(), llm_settings={"reads_images": True})) as client:
        body = capabilities(client)
        assert body["images"] is True and "Reads images" in body["reason"]


def test_capabilities_when_not_configured(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap, FakeLLM(), configured=False)) as client:
        assert capabilities(client) == {"images": False, "reason": UNCONFIGURED}


# --------------------------------------------------------------------------- the logs


def test_recorded_requests_hold_the_hash_of_an_image_and_never_its_bytes() -> None:
    data = png("green")
    encoded = base64.b64encode(data).decode()
    url = "data:image/png;base64," + encoded
    messages = [
        {"role": "system", "content": "s"},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "look"},
                {"type": "image_url", "image_url": {"url": url, "detail": "auto"}},
                {"type": "image_url", "image_url": {"url": "https://x.test/p.png"}},
                {"type": "image_url", "image_url": {"url": "data:text/plain,hi"}},
            ],
        },
    ]
    digest = hashlib.sha256(data).hexdigest()
    out = redact_images(messages)
    parts = out[1]["content"]
    assert parts[1]["image_url"] == {"url": f"sha256:{digest}", "detail": "auto"}
    assert parts[2]["image_url"]["url"] == "https://x.test/p.png"  # other URLs stay
    assert parts[3]["image_url"]["url"] == "data:text/plain,hi"
    assert encoded in json.dumps(messages)  # the argument is not changed
    assert encoded not in json.dumps(out)
    assert hashes_in(out) == {digest}


def call_ids(client: TestClient, app: Any) -> list[int]:
    client.portal.call(app.state.ctx.tracing.flush)
    items = client.get("/api/logs/llm", params={"purpose": "chat"}).json()["items"]
    return [i["id"] for i in items]


def test_a_logged_call_lists_the_attachments_its_images_belong_to(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(say("A square."))
    app = make_app(bootstrap, llm, llm_settings={"reads_images": True})
    data = png("red")
    encoded = base64.b64encode(data).decode()
    with TestClient(app) as client:
        sid = session_of(upload(client, [("shot.png", data), ("n.txt", b"hi")], "see"))
        [call_id] = call_ids(client, app)
        detail = client.get(f"/api/logs/llm/{call_id}").json()
        raw = json.dumps(detail["messages"])
        assert encoded not in raw and "sha256:" in raw
        [image] = detail["images"]
        [att, _] = user_messages(client, sid)[0]["meta"]["attachments"]
        assert image == {
            "sha256": att["sha256"],
            "session_id": sid,
            "attachment_id": att["id"],
            "name": "shot.png",
            "mime": "image/png",
            "size": len(data),
        }
        assert encoded not in client.get(f"/api/logs/llm/{call_id}/export").text
        # the chat is deleted: the file is gone, so the image is no longer listed
        client.delete(f"/api/chat/sessions/{sid}")
        assert client.get(f"/api/logs/llm/{call_id}").json()["images"] == []


def test_an_image_of_no_attachment_is_left_out(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(say("A square."))
    app = make_app(bootstrap, llm, llm_settings={"reads_images": True})
    with TestClient(app) as client:
        sid = session_of(upload(client, [("shot.png", png())], "see"))
        [call_id] = call_ids(client, app)
        [att] = user_messages(client, sid)[0]["meta"]["attachments"]
        ctx = app.state.ctx

        async def change() -> None:  # the stored attachment no longer matches the hash
            await ctx.db.execute(
                "UPDATE chat_messages SET meta = REPLACE(meta, ?, ?) WHERE session_id = ?",
                (att["sha256"], "0" * 64, sid),
            )

        client.portal.call(change)
        assert client.get(f"/api/logs/llm/{call_id}").json()["images"] == []


# --------------------------------------------------------------------------- compaction


def test_an_image_counts_as_its_text_and_never_as_its_base64() -> None:
    line = "Attached image a.png (image/png, 9 bytes):"
    small = ModelRequest(parts=[UserPromptPart(content=[line])])
    big = BinaryContent(data=b"\x89PNG" * 500_000, media_type="image/png")
    with_image = ModelRequest(parts=[UserPromptPart(content=[line, big])])
    assert estimate_token_count([with_image]) == estimate_token_count([small])


def test_the_summarizer_is_given_the_image_line_and_no_bytes() -> None:
    from pydantic_ai_harness.compaction._summarizing_compaction import _request_part_element

    raw = BinaryContent(data=b"RAW-IMAGE-BYTES", media_type="image/png")
    element = _request_part_element(UserPromptPart(content=["see this", raw]), False, None)
    assert element is not None and "see this" in element and "RAW-IMAGE" not in element


def test_history_replays_the_parts_a_user_message_is_made_of() -> None:
    image = BinaryContent(data=b"abc", media_type="image/png")
    messages = history_messages(
        [
            {"role": "user", "content": ["look", image]},
            {"role": "assistant", "content": "a dog"},
            {"role": "user", "content": "plain"},
        ]
    )
    assert messages[0].parts[0].content == ["look", image]  # type: ignore[union-attr]
    assert messages[2].parts[0].content == "plain"  # type: ignore[union-attr]


# --------------------------------------------------------------------------- settings


def test_only_the_main_model_has_the_reads_images_box() -> None:
    schema = Settings.model_json_schema()["$defs"]
    assert "reads_images" in schema["MainLLMSettings"]["properties"]
    for other in ("WorkerLLMSettings", "DecisionLLMSettings"):
        assert "reads_images" not in schema[other]["properties"]
    # a worker model used where the main one is expected (the connection test) still validates
    s = Settings(llm=LLMSettings(base_url=LLM_URL, model="m"))
    assert s.llm.reads_images is False and s.llm.model == "m"
