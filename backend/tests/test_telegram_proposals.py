"""Proposals in Telegram: a new proposal comes with Approve / Reject buttons; a decision from
either side edits the message with the outcome."""

from __future__ import annotations

import sqlite3
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.config import Bootstrap

from .test_jobs import SCRIPT
from .test_telegram import (
    CHAT,
    STRANGER,
    FakeTelegram,
    make_app,
    press,
    running,
    settle,
    wait_for,
)

pytestmark = pytest.mark.usefixtures("skip_evidence")

NEW = "#!/bin/sh\necho 'OK - the pump runs | rpm=900'\n"


def file_proposal(
    client: TestClient, app: Any, kind: str = "disable", payload: dict[str, Any] | None = None
) -> dict[str, Any]:
    if client.get("/api/jobs/pump:rpm").status_code == 404:
        made = client.post(
            "/api/jobs",
            json={"slug": "pump:rpm", "name": "Pump", "kind": "check", "script": SCRIPT},
        )
        assert made.status_code == 201, made.text
    return client.portal.call(  # type: ignore[union-attr,no-any-return]
        lambda: app.state.ctx.proposals.create(
            kind, "pump:rpm", payload or {}, "The pump is noisy.", "chat", "s1"
        )
    )


def stored(bootstrap: Bootstrap) -> int:
    conn = sqlite3.connect(bootstrap.db_path)
    try:
        row = conn.execute(
            "SELECT COUNT(*) FROM kv WHERE key LIKE 'telegram.proposal.%'"
        ).fetchone()
    finally:
        conn.close()
    return int(row[0])


def test_a_proposal_is_sent_with_buttons_and_approve_applies_it(bootstrap: Bootstrap) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        proposal = file_proposal(client, app, "improve_script", {"script": NEW})
        sent = wait_for(lambda: tg.of("sendMessage"))[0]
        assert sent["chat_id"] == CHAT
        assert "Proposal: a new script" in sent["text"] and "Pump" in sent["text"]
        assert "The pump is noisy." in sent["text"] and "Script: 2 lines" in sent["text"]
        assert len(sent["reply_markup"]["inline_keyboard"]) == 1  # no web_url: no Review
        buttons = sent["reply_markup"]["inline_keyboard"][0]
        assert [b["text"] for b in buttons] == ["✅ Approve", "❌ Reject"]
        assert all(len(b["callback_data"]) <= 64 for b in buttons)
        assert buttons[0]["callback_data"].startswith(f"pa:{proposal['id']}:")
        assert buttons[1]["callback_data"].startswith(f"pr:{proposal['id']}:")
        wait_for(lambda: stored(bootstrap) == 1)
        assert client.get("/api/jobs/pump:rpm").json()["script"] == SCRIPT  # nothing yet

        tg.feed(press(buttons[0]["callback_data"], 1001))
        edit = wait_for(lambda: tg.of("editMessageText"))[0]
        assert edit["message_id"] == 1001 and "Approved (from telegram)" in edit["text"]
        assert "reply_markup" not in edit  # the buttons are gone
        assert tg.of("answerCallbackQuery")[0]["text"] == "Approved."
        shown = client.get(f"/api/proposals/{proposal['id']}").json()
        assert shown["status"] == "approved" and shown["decided_by"] == "telegram"
        assert client.get("/api/jobs/pump:rpm").json()["script"] == NEW
        wait_for(lambda: stored(bootstrap) == 0)

        # pressing again says it is decided already and changes nothing
        tg.feed(press(buttons[0]["callback_data"], 1001))
        wait_for(lambda: len(tg.of("answerCallbackQuery")) == 2)
        assert "already" in tg.of("answerCallbackQuery")[-1]["text"]


def test_reject_leaves_the_check_alone(bootstrap: Bootstrap) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        proposal = file_proposal(client, app, "schedule", {"cron": "0 6 * * *"})
        sent = wait_for(lambda: tg.of("sendMessage"))[0]
        assert "Schedule: 0 6 * * *" in sent["text"]
        reject = sent["reply_markup"]["inline_keyboard"][0][1]
        tg.feed(press(reject["callback_data"], 1001))
        edit = wait_for(lambda: tg.of("editMessageText"))[0]
        assert "Rejected (from telegram)" in edit["text"]
        assert client.get(f"/api/proposals/{proposal['id']}").json()["status"] == "rejected"
        assert client.get("/api/jobs/pump:rpm").json()["cron"] is None


def test_with_the_web_address_set_a_review_button_opens_the_proposal(
    bootstrap: Bootstrap,
) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg, telegram={"web_url": "https://asm.example.test/"})
    with running(app, tg) as client:
        proposal = file_proposal(client, app)
        rows = wait_for(lambda: tg.of("sendMessage"))[0]["reply_markup"]["inline_keyboard"]
        assert [b["text"] for b in rows[0]] == ["✅ Approve", "❌ Reject"]
        assert rows[1] == [
            {"text": "🔍 Review", "url": f"https://asm.example.test/#/proposals/{proposal['id']}"}
        ]


def test_a_decision_on_the_web_edits_the_message(bootstrap: Bootstrap) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        proposal = file_proposal(client, app)
        wait_for(lambda: tg.of("sendMessage"))
        assert client.post(f"/api/proposals/{proposal['id']}/approve").status_code == 200
        edit = wait_for(lambda: tg.of("editMessageText"))[0]
        assert edit["message_id"] == 1001 and "Approved (from web)" in edit["text"]
        assert "reply_markup" not in edit
        assert client.get("/api/jobs/pump:rpm").json()["enabled"] is False


def test_a_change_that_does_not_apply_is_told_in_the_message(bootstrap: Bootstrap) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        proposal = client.portal.call(  # type: ignore[union-attr]
            lambda: app.state.ctx.proposals.create(
                "new_check",
                "",
                {"slug": "fan:speed", "name": "Fan", "script": SCRIPT},
                "More coverage.",
                "chat",
                "s1",
            )
        )
        sent = wait_for(lambda: tg.of("sendMessage"))[0]
        assert "Proposal: a new check" in sent["text"] and "Fan" in sent["text"]
        made = client.post(
            "/api/jobs",
            json={"slug": "fan:speed", "name": "Mine", "kind": "check", "script": SCRIPT},
        )
        assert made.status_code == 201
        approve = sent["reply_markup"]["inline_keyboard"][0][0]
        tg.feed(press(approve["callback_data"], 1001))
        edit = wait_for(lambda: tg.of("editMessageText"))[0]
        assert "did not apply" in edit["text"] and "fan:speed" in edit["text"]
        assert "did not apply" in tg.of("answerCallbackQuery")[0]["text"]
        assert client.get(f"/api/proposals/{proposal['id']}").json()["status"] == "failed"


def test_forged_buttons_and_chats_outside_the_allowlist_do_nothing(bootstrap: Bootstrap) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        proposal = file_proposal(client, app)
        sent = wait_for(lambda: tg.of("sendMessage"))[0]
        good = sent["reply_markup"]["inline_keyboard"][0][0]["callback_data"]
        number = proposal["id"]
        for forged in (
            f"pa:{number}:deadbeef0000",  # made-up signature
            good.replace("pa:", "pr:", 1),  # the signature of the other decision
            f"pa:{number + 1}:{good.rsplit(':', 1)[1]}",  # the signature of another proposal
            "pa:oops",
            "pa:1",
        ):
            tg.feed(press(forged, 1001))
        wait_for(lambda: len(tg.of("answerCallbackQuery")) == 5)
        assert {b["text"] for b in tg.of("answerCallbackQuery")} == {"Invalid button."}
        assert client.get(f"/api/proposals/{number}").json()["status"] == "pending"
        assert tg.of("editMessageText") == []
        tg.feed(press(good, 1, chat=STRANGER))  # valid signature, chat not allowed
        settle()
        assert len(tg.of("answerCallbackQuery")) == 5
        assert client.get(f"/api/proposals/{number}").json()["status"] == "pending"


def test_a_button_of_a_proposal_that_is_gone_says_so(bootstrap: Bootstrap) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        proposal = file_proposal(client, app)
        wait_for(lambda: tg.of("sendMessage"))
        conn = sqlite3.connect(bootstrap.db_path)
        conn.execute("DELETE FROM proposals WHERE id = ?", (proposal["id"],))
        conn.commit()
        conn.close()
        data = f"pa:{proposal['id']}:{app.state.ctx.telegram._sign_text('pa', str(proposal['id']))}"
        tg.feed(press(data, 1001))
        wait_for(lambda: tg.of("answerCallbackQuery"))
        assert "no longer exists" in tg.of("answerCallbackQuery")[0]["text"]


def test_a_proposal_decided_while_the_bot_was_down_is_edited_on_start(bootstrap: Bootstrap) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        proposal = file_proposal(client, app)
        wait_for(lambda: stored(bootstrap) == 1)
    # the app is stopped: the owner decides in the database, as a web decision would have
    conn = sqlite3.connect(bootstrap.db_path)
    conn.execute(
        "UPDATE proposals SET status = 'rejected', decided = 1.0, decided_by = 'web' WHERE id = ?",
        (proposal["id"],),
    )
    conn.commit()
    conn.close()
    tg2 = FakeTelegram()
    with running(make_app(bootstrap, tg2), tg2):
        edit = wait_for(lambda: tg2.of("editMessageText"))[0]
        assert "Rejected (from web)" in edit["text"] and edit["message_id"] == 1001
        wait_for(lambda: stored(bootstrap) == 0)
