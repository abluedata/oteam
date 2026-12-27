"""Disposable, opt-in Android emulator pairing test over the public Oteam relay."""

import asyncio
import os
import re
from pathlib import Path

import pytest
import segno
from tests.manual.phone_trial import prepare
from tests.support.app import octop_client

from octop.infra.db.pool import SqlitePool
from octop.infra.remote_access.cloud import ORIGIN
from octop.infra.utils.paths import PathLayout


@pytest.mark.skipif(not os.getenv("OTEAM_ANDROID_QA"), reason="needs the dedicated test emulator")
async def test_native(tmp_octop_home, monkeypatch, capfd):
    directory = Path(os.environ["OTEAM_ANDROID_QA"]).resolve(strict=True)
    assert directory.stat().st_mode & 0o077 == 0
    assert not any(directory.iterdir()), "choose an empty private temporary directory"
    for key in tuple(os.environ):
        if key.startswith("OCTOP_"):
            monkeypatch.delenv(key)
    db = PathLayout(tmp_octop_home).db
    monkeypatch.setenv("OCTOP_HOME", str(tmp_octop_home))
    monkeypatch.setenv("OCTOP_DATABASE_DRIVER", "sqlite")
    monkeypatch.setenv("OCTOP_DATABASE_SQLITE_PATH", str(db))
    async with octop_client(tmp_octop_home) as (client, server):
        assert (
            isinstance(server.services.db, SqlitePool)
            and server.services.db.path.resolve() == db.resolve()
        )
        tid, token = await prepare(client, tmp_octop_home)
        auth = {"Authorization": "Bearer " + token}
        link = client._octop_app.state.phone_host
        monkeypatch.setenv("OCTOP_DESKTOP_SHELL", "1")

        def say(message):
            with capfd.disabled():
                print(message, flush=True)

        async def devices():
            result = await client.get("/api/remote/devices", headers=auth)
            return result.json()["devices"]

        try:
            await link.enable()
            await asyncio.wait_for(link.online.wait(), 30)
            scope = {"target_type": "team_task", "target_id": tid}
            target = next(
                t
                for t in (await client.get("/api/remote/targets", headers=auth)).json()["items"]
                if t["target_id"] == tid
            )
            assert target["status"] == "waiting"
            invite = (
                await client.post("/api/remote/pairings", headers=auth, json={"targets": [scope]})
            ).json()
            url = ORIGIN + "/phone#" + invite["code"] + "." + link.route
            qr = segno.make_qr(url, error="m")
            qr.save(str(directory / "qr.png"), scale=6, border=4, kind="png")
            (directory / "link").write_text(url)
            say("Disposable QR ready")
            async with asyncio.timeout(297):
                while not (rows := await devices()):
                    await asyncio.sleep(0.5)
                row = rows[0]
                assert row["status"] == "pending" and row["targets"] == [scope]
                say("Pending approval")
                while not (directory / "check").is_file():
                    await asyncio.sleep(0.3)
                code = (directory / "check").read_text().strip()
                assert re.fullmatch(r"\d{6}", code) and code == row["verification_code"]
                path = "/api/remote/devices/" + row["device_id"]
                result = await client.post(
                    path + "/approve", headers=auth, json={"verification_code": code}
                )
                assert result.status_code == 200
                say("Verification matched and approved")
            async with asyncio.timeout(300):
                while True:
                    items = (await client.get("/api/remote/targets", headers=auth)).json()["items"]
                    found = next(t for t in items if t["target_id"] == tid)
                    if found["status"] == "stopped":
                        break
                    await asyncio.sleep(0.5)
                say("Desktop confirmed stop")
                while not (directory / "revoke").exists():
                    await asyncio.sleep(0.3)
                assert (await client.delete(path, headers=auth)).status_code == 200
                say("Revoked at desktop")
                await asyncio.sleep(8)
        finally:
            await link.stop(disable=True)
            for name in ["link", "qr.png", "check", "revoke"]:
                (directory / name).unlink(missing_ok=True)
