"""Exercise the real desktop auth, device grant and WS transport with a bounded run fixture."""

from __future__ import annotations

import asyncio
import base64
import time

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from starlette.websockets import WebSocketDisconnect

from tests.support.http import ws_connect

URL = "/api/remote"
A = {"target_type": "team_task", "target_id": "T1"}
B = {"target_type": "group", "target_id": "G2"}
RUN = {**A, "run_id": "R3"}
REQUEST = {**RUN, "request_id": "q"}
COMMAND = {**RUN, "command_id": "C7", "kind": "stop", "generation": 7}


class Runs:
    """Stand-in for the separately shipped run adapter. Intentionally grants both targets."""

    def __init__(self):
        self.visible = [A, B]
        self.commands = []
        self.owner = None
        self.frames = []

    async def targets(self, uid):
        self.owner = uid
        return {
            "items": [
                {
                    **item,
                    "run_id": "R3" if item == A else "R4",
                    "status": "waiting",
                    "capabilities": ["stop"],
                    "title": item["target_id"],
                }
                for item in self.visible
            ]
        }

    async def authorize(self, uid, typ, tid, rid):
        return {"target_type": typ, "target_id": tid} in self.visible and rid in (
            "",
            "R3" if tid == "T1" else "R4",
        )

    async def snapshot(self, uid, typ, tid, rid):
        return {
            **RUN,
            "epoch": 1,
            "through_seq": len(self.frames),
            "status": "waiting",
            "stream_id": "S1",
            "generation": 7,
            "requirements_version": 2,
            "messages": [],
            "appends": [],
            "steps": [],
            "pending": [],
        }

    async def events(self, uid, typ, tid, rid, after, epoch):
        assert epoch == 1
        return self.frames[after:]

    async def command(self, uid, device_id, typ, tid, rid, command):
        self.commands.append((uid, device_id, command))
        return {
            **COMMAND,
            "generation": 8,
            "requirements_version": 2,
            "status": "stopped",
            "received_at": 1212,
        }

    async def lookup(self, uid, device_id, typ, tid, rid, command_id):
        if self.commands and self.commands[-1][:2] == (uid, device_id) and command_id == "C7":
            return {
                **COMMAND,
                "generation": 8,
                "requirements_version": 2,
                "status": "stopped",
                "received_at": 1212,
            }
        return None


@pytest.fixture
async def remote(env_admin_alice, monkeypatch):
    client, server, owner, other = env_admin_alice
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    runs = Runs()
    client._octop_app.state.remote_runs = runs
    return client, server, runs, owner, other


def ws_for(client, origin=b"http://127.0.0.1:5173"):
    async def local(scope, receive, send):
        scope["headers"] = [(b"host", b"127.0.0.1:8088"), (b"origin", origin)]
        scope["client"] = ("127.0.0.1", 60001)
        await client._octop_app(scope, receive, send)

    return ws_connect(local, URL + "/connect")


async def invite(client, auth, targets=None):
    response = await client.post(URL + "/pairings", json={"targets": targets or [A]}, headers=auth)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    issued = response.json()
    assert time.time() < issued["expires_at"] <= time.time() + 300
    return issued


async def proof(ws, key):
    frame = await ws.receive_json()
    assert frame["type"] == "challenge"
    der = key.sign(frame["challenge"].encode("ascii"), ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    return base64.b64encode(r.to_bytes(32, "big") + s.to_bytes(32, "big")).decode()


async def claim(client, key, code):
    async with ws_for(client) as ws:
        spki = key.public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        await ws.send_json(
            {
                "type": "claim",
                "code": code,
                "public_key": base64.b64encode(spki).decode(),
                "name": "我的手机",
                "signature": await proof(ws, key),
            }
        )
        return await ws.receive_json()


async def login(ws, key, device_id):
    frame = {"type": "authenticate", "device_id": device_id, "signature": await proof(ws, key)}
    await ws.send_json(frame)
    return frame


async def approve(client, auth, grant, expected=200):
    response = await client.post(
        URL + f"/devices/{grant['device_id']}/approve",
        headers=auth,
        json={"verification_code": grant["verification_code"]},
    )
    assert response.status_code == expected, response.text


async def test_desktop_only_by_default_and_explicit_device_scope(remote, monkeypatch):
    c, _, _, auth, _ = remote
    monkeypatch.delenv("OCTOP_REMOTE_ACCESS")
    assert (await c.get(URL + "/targets")).status_code == 401
    targets = await c.get(URL + "/targets", headers=auth)
    assert targets.status_code == 200
    assert len(targets.json()["items"]) == 2
    assert (await c.post(URL + "/pairings", json={"targets": [A]}, headers=auth)).status_code == 403
    with pytest.raises(WebSocketDisconnect):
        async with ws_for(c):
            pytest.fail("remote access disabled")
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    with pytest.raises(WebSocketDisconnect):
        async with ws_for(c, b"https://untrusted.invalid"):
            pytest.fail("cross-site origin")
    response = await c.post(
        URL + "/pairings", json={"targets": [A, {**B, "target_id": "private"}]}, headers=auth
    )
    assert response.status_code == 403


async def test_single_use_and_desktop_confirmation(remote):
    c, server, runs, auth, other = remote
    key = ec.generate_private_key(ec.SECP256R1())
    issued = await invite(c, auth)
    results = await asyncio.gather(*(claim(c, key, issued["code"]) for _ in range(2)))
    assert sorted(frame["type"] for frame in results) == ["claimed", "error"]
    grant = next(frame for frame in results if frame["type"] == "claimed")
    device_id = grant["device_id"]
    assert issued["device_id"] == device_id
    async with ws_for(c) as ws:
        await login(ws, key, device_id)
        assert (await ws.receive_json())["type"] == "pending"
    assert (await c.get(URL + "/devices", headers=other)).json()["devices"] == []
    listed = (await c.get(URL + "/devices", headers=auth)).json()["devices"]
    assert len(listed) == 1 and listed[0]["verification_code"] == grant["verification_code"]
    assert "public_key" not in listed[0] and "code" not in listed[0]
    await approve(c, other, grant, 403)
    await approve(
        c,
        auth,
        {
            **grant,
            "verification_code": str((int(grant["verification_code"]) + 1) % 1000000).zfill(6),
        },
        403,
    )
    await approve(c, auth, grant)
    async with ws_for(c) as ws:
        old = await login(ws, key, device_id)
        ready = await ws.receive_json()
        assert ready["type"] == "ready"
        assert [t["target_id"] for t in ready["targets"]] == ["T1"]
    async with ws_for(c) as ws:
        await ws.receive_json()
        await ws.send_json(old)
        assert (await ws.receive_json())["status"] == 403
    async with ws_for(c) as ws:
        await login(ws, ec.generate_private_key(ec.SECP256R1()), device_id)
        assert (await ws.receive_json())["status"] == 403
    from octop.infra.remote_access.devices import DeviceAccess

    devices = DeviceAccess(server.services.db)
    assert devices.authorized(device_id, runs.owner, "team_task", "T1")
    assert not devices.authorized(device_id, runs.owner, "group", "G2")
    assert not devices.authorized(device_id, runs.owner + 1, "team_task", "T1")


async def test_cancel_expiry_and_revoke_live_connection(remote, monkeypatch):
    c, server, runs, auth, other = remote
    key = ec.generate_private_key(ec.SECP256R1())
    issued = await invite(c, auth)
    path = URL + "/pairings/" + issued["pairing_id"]
    assert (await c.delete(path, headers=other)).status_code == 403
    assert (await c.delete(path, headers=auth)).status_code == 200
    assert (await claim(c, key, issued["code"]))["code"] == "invalid_pairing"
    issued = await invite(c, auth)
    with monkeypatch.context() as patch:
        patch.setattr("octop.infra.remote_access.devices.now_ts", lambda: issued["expires_at"])
        assert (await claim(c, key, issued["code"]))["code"] == "invalid_pairing"
    grant = await claim(c, key, (await invite(c, auth))["code"])
    await approve(c, auth, grant)
    did = grant["device_id"]
    async with ws_for(c) as ws:
        await login(ws, key, did)
        assert (await ws.receive_json())["type"] == "ready"
        assert (await c.delete(URL + "/devices/" + did, headers=other)).status_code == 403
        assert (await c.delete(URL + "/devices/" + did, headers=auth)).status_code == 200
        assert (await ws.receive_json(timeout=2))["code"] == "revoked"
    async with ws_for(c) as ws:
        await login(ws, key, did)
        assert (await ws.receive_json())["code"] == "revoked"
    from octop.infra.remote_access.devices import DeviceAccess

    assert not DeviceAccess(server.services.db).authorized(did, runs.owner, "team_task", "T1")


async def test_desktop_run_envelopes(remote):
    c, _, runs, auth, _ = remote
    assert (await c.get(URL + "/runs/R3", headers=auth, params=A)).json()["through_seq"] == 0
    assert (
        await c.get(URL + "/runs/R3/events", headers=auth, params={**A, "after_seq": 0, "epoch": 1})
    ).json() == {"events": []}
    lookup = URL + "/commands/C7"
    assert (await c.get(lookup, headers=auth, params=RUN)).json() == {"receipt": None}
    response = await c.post(URL + "/commands", headers=auth, json=COMMAND)
    assert response.json()["command_id"] == "C7"
    assert runs.commands[0][1:] == ("", COMMAND)
    assert (await c.get(lookup, headers=auth, params=RUN)).json() == {"receipt": response.json()}
    assert (
        await c.post(URL + "/commands", headers=auth, json={**COMMAND, "user_id": 99})
    ).status_code == 422
    assert (await c.get(URL + "/runs/R4", headers=auth, params=A)).status_code == 403


async def test_phone_stream_ack_lookup_and_permission_loss(remote):
    c, _, runs, auth, _ = remote
    key = ec.generate_private_key(ec.SECP256R1())
    grant = await claim(c, key, (await invite(c, auth))["code"])
    await approve(c, auth, grant)
    did = grant["device_id"]
    async with ws_for(c) as ws:
        await login(ws, key, did)
        assert (await ws.receive_json())["type"] == "ready"
        for attack in [
            {**REQUEST, **B, "run_id": "R4", "type": "snapshot"},
            {**REQUEST, "type": "snapshot", "run_id": "R4"},
            {**REQUEST, "type": "command", "command": {**COMMAND, **B}},
            {**REQUEST, "type": "command", "command": {**COMMAND, "user_id": 55}},
            {**REQUEST, **B, "run_id": "R4", "type": "lookup", "command_id": "C7"},
        ]:
            await ws.send_json(attack)
            assert (await ws.receive_json())["status"] in (403, 422)
        assert not runs.commands
        await ws.send_json({**REQUEST, "type": "snapshot"})
        assert (await ws.receive_json())["snapshot"]["through_seq"] == 0
        await ws.send_json({**REQUEST, "type": "subscribe", "after_seq": 0, "epoch": 1})
        runs.frames.append(
            {
                **RUN,
                "stream_id": "S1",
                "status": "waiting",
                "generation": 7,
                "requirements_version": 2,
                "epoch": 1,
                "seq": 1,
                "kind": "delta",
                "delta": "中文",
            }
        )
        event = await ws.receive_json(timeout=2)
        assert event["event"]["delta"] == "中文"
        await ws.send_json({**REQUEST, "type": "command", "command": COMMAND})
        assert (await ws.receive_json())["receipt"]["command_id"] == "C7"
        assert runs.commands == [(runs.owner, did, COMMAND)]
    async with ws_for(c) as ws:
        await login(ws, key, did)
        await ws.receive_json()
        await ws.send_json({**REQUEST, "type": "lookup", "command_id": "C7"})
        assert (await ws.receive_json())["receipt"]["command_id"] == "C7"
        await ws.send_json({**REQUEST, "type": "subscribe", "after_seq": 1, "epoch": 1})
        runs.visible.remove(A)
        runs.frames.append({**RUN, "epoch": 1, "seq": 2, "kind": "delta", "delta": "private"})
        denied = await ws.receive_json(timeout=2)
        assert denied.get("code") == "forbidden" or denied.get("targets") == []
        assert "private" not in str(denied)


async def test_new_connection_retires_old_one_and_auth_version_change_invalidates(remote):
    c, server, runs, auth, _ = remote
    key = ec.generate_private_key(ec.SECP256R1())
    grant = await claim(c, key, (await invite(c, auth, [A, B]))["code"])
    await approve(c, auth, grant)
    did = grant["device_id"]
    async with ws_for(c) as old, ws_for(c) as new:
        await login(old, key, did)
        assert len((await old.receive_json())["targets"]) == 2
        await login(new, key, did)
        assert (await new.receive_json())["type"] == "ready"
        assert (await old.receive_json(timeout=2))["code"] == "superseded"
        with server.services.db.transaction() as conn:
            conn.execute(
                "UPDATE users SET password_version=password_version+1 WHERE id=?", (runs.owner,)
            )
        assert (await new.receive_json(timeout=2))["code"] == "revoked"


async def test_pairing_returns_only_valid_https_origins_and_clocked_stream_path(
    remote, monkeypatch
):
    c, _, runs, auth, _ = remote
    for invalid in [
        "http://untrusted.test",
        "https://user@site.test",
        "https://site.test/path",
        "https://site.test?query",
    ]:
        monkeypatch.setenv("OCTOP_REMOTE_ORIGIN", invalid)
        assert not (await invite(c, auth)).get("phone_origin")
    monkeypatch.setenv("OCTOP_REMOTE_ORIGIN", "https://phone.example")
    issued = await invite(c, auth)
    assert issued.get("phone_origin") == "https://phone.example"
    key = ec.generate_private_key(ec.SECP256R1())
    grant = await claim(c, key, issued["code"])
    await approve(c, auth, grant)
    async with ws_for(c) as ws:
        await login(ws, key, grant["device_id"])
        assert (await ws.receive_json())["path"] == "loopback"
        await ws.send_json({"type": "ping", "request_id": "123", "run_id": ""})
        assert (await ws.receive_json())["type"] == "pong"
        runs.frames.append({**RUN, "epoch": 1, "seq": 2, "kind": "delta", "delta": "gap"})
        await ws.send_json({**REQUEST, "type": "subscribe", "epoch": 1, "after_seq": 0})
        assert (await ws.receive_json(timeout=2))["code"] == "snapshot_required"


async def test_phone_projections_protect_executor_claims_and_wrong_target_results(remote):
    c, _, runs, auth, _ = remote
    key = ec.generate_private_key(ec.SECP256R1())
    grant = await claim(c, key, (await invite(c, auth))["code"])
    await approve(c, auth, grant)
    original = runs.snapshot

    async def additional(*args):
        result = await original(*args)
        return {
            **result,
            "internal": "never-share",
            "steps": [
                {
                    "step_id": "S1",
                    "node_id": "N",
                    "status": "running",
                    "generation": 7,
                    "requirements_version": 2,
                    "claim_id": "never-share",
                    "evidence": "never-share",
                }
            ],
        }

    async def other(*args):
        return {**(await original(*args)), **B, "run_id": "R4"}

    runs.snapshot = additional
    async with ws_for(c) as ws:
        await login(ws, key, grant["device_id"])
        await ws.receive_json()
        await ws.send_json({**REQUEST, "type": "snapshot"})
        frame = await ws.receive_json()
        assert frame["snapshot"]["steps"][0]["step_id"] == "S1"
        assert "never-share" not in str(frame)
        runs.snapshot = other
        await ws.send_json({**REQUEST, "type": "snapshot"})
        assert (await ws.receive_json())["code"] == "forbidden"


async def test_lagging_phone_gets_a_snapshot_boundary_while_live_phone_keeps_receiving(remote):
    c, _, runs, auth, _ = remote
    credentials = []
    for _ in range(2):
        key = ec.generate_private_key(ec.SECP256R1())
        grant = await claim(c, key, (await invite(c, auth))["code"])
        await approve(c, auth, grant)
        credentials.append((key, grant["device_id"]))
    runs.frames.extend(
        {
            **RUN,
            "stream_id": "S1",
            "status": "waiting",
            "generation": 7,
            "requirements_version": 2,
            "epoch": 1,
            "seq": seq,
            "kind": "delta",
            "delta": "中",
        }
        for seq in range(1, 201)
    )
    async with ws_for(c) as lagging, ws_for(c) as live:
        for channel, identity in zip((lagging, live), credentials, strict=True):
            await login(channel, *identity)
            assert (await channel.receive_json())["type"] == "ready"
        await lagging.send_json({**REQUEST, "type": "subscribe", "epoch": 1, "after_seq": 0})
        await live.send_json({**REQUEST, "type": "subscribe", "epoch": 1, "after_seq": 199})
        assert (await live.receive_json(timeout=2))["event"]["seq"] == 200
        assert (await lagging.receive_json(timeout=2)).get("code") == "snapshot_required"
        await lagging.send_json({**REQUEST, "type": "snapshot"})
        assert (await lagging.receive_json())["snapshot"]["through_seq"] == 200
        await lagging.send_json({**REQUEST, "type": "command", "command": COMMAND})
        assert (await lagging.receive_json())["receipt"]["command_id"] == "C7"
