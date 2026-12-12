"""Phone snapshots retain a single bounded transfer per authenticated socket."""

import json

import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from octop.infra.remote_access import transport
from tests.integration.test_remote_access import (
    COMMAND,
    REQUEST,
    A,
    B,
    Runs,
    approve,
    claim,
    invite,
    login,
    ws_for,
)

TEXT = '汉字🙂\\"' * 100000
NEXT = {**REQUEST, "type": "snapshot_next", "offset": 0}


class LongRuns(Runs):
    async def snapshot(self, *args):
        return {
            **await super().snapshot(*args),
            "messages": [{"message_id": "m", "speaker_id": "Writer", "text": TEXT}],
            "internal": "never exposed",
        }


@pytest.fixture
async def phone(env, monkeypatch):
    client, _, auth = env
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    runs = LongRuns()
    client._octop_app.state.remote_runs = runs
    key = ec.generate_private_key(ec.SECP256R1())
    grant = await claim(client, key, (await invite(client, auth, [A, B]))["code"])
    await approve(client, auth, grant)
    async with ws_for(client) as ws:
        await login(ws, key, grant["device_id"])
        assert (await ws.receive_json())["type"] == "ready"
        yield ws, runs


async def begin(ws):
    await ws.send_json({**REQUEST, "type": "snapshot"})
    frame = await ws.receive_json()
    assert frame["type"] == "snapshot_begin"
    assert frame["head"]["generation"] == 7
    assert "messages" not in frame["head"]
    return frame["total"]


async def stop(ws):
    await ws.send_json({**REQUEST, "request_id": "stop", "type": "command", "command": COMMAND})
    assert (await ws.receive_json())["receipt"]["status"] == "stopped"


async def test_single_large_message_round_trip_and_stop_before_pulling_parts(phone):
    ws, _ = phone
    total = await begin(ws)
    assert total > transport.MAX_FRAME_BYTES
    await stop(ws)
    body = bytearray()
    while len(body) < total:
        await ws.send_json({**NEXT, "offset": len(body)})
        frame = await ws.receive_json()
        assert frame["type"] == "snapshot_part"
        assert frame["offset"] == len(body)
        assert len(json.dumps(frame, ensure_ascii=False).encode()) <= transport.MAX_FRAME_BYTES
        body.extend(frame["data"].encode())
    assert len(body) == total
    snapshot = json.loads(body)
    assert snapshot["messages"][0]["text"] == TEXT
    assert "internal" not in snapshot


async def test_part_cannot_be_fetched_from_another_scope_or_after_access_loss(phone):
    ws, runs = phone
    await begin(ws)
    await ws.send_json({**NEXT, **B, "run_id": "R4"})
    assert (await ws.receive_json())["status"] == 409
    await begin(ws)
    runs.visible = [B]
    await ws.send_json(NEXT)
    assert (await ws.receive_json())["status"] == 403


async def test_total_limit_still_permits_stop(phone, monkeypatch):
    ws, _ = phone
    monkeypatch.setattr(transport, "MAX_SNAPSHOT_BYTES", transport.MAX_FRAME_BYTES)
    assert await begin(ws) > transport.MAX_SNAPSHOT_BYTES
    await stop(ws)
    await ws.send_json(NEXT)
    assert (await ws.receive_json())["status"] == 409


async def test_oversize_live_event_requests_snapshot_instead_of_repeating_event(phone):
    ws, runs = phone
    runs.frames.append(
        {
            **A,
            "run_id": "R3",
            "generation": 7,
            "requirements_version": 2,
            "status": "waiting",
            "stream_id": "S1",
            "seq": 1,
            "epoch": 1,
            "kind": "delta",
            "delta": TEXT,
        }
    )
    await ws.send_json({**REQUEST, "type": "subscribe", "after_seq": 0, "epoch": 1})
    assert await ws.receive_json() == {
        "type": "error",
        "request_id": "q",
        "status": 409,
        "code": "snapshot_required",
    }
    assert await begin(ws) > transport.MAX_FRAME_BYTES
