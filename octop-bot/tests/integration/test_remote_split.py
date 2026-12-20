"""The relay may live on a different controlled host. The desktop key stays local."""

from __future__ import annotations

import asyncio
import os
import ssl
import sys

import httpx

from octop.infra.remote_access import relay
from octop.infra.remote_access.devices import DeviceAccess
from tests.integration.test_remote_relay import identity
from tests.integration.test_remote_relay_site import ASSETS, ROOT


async def test_relay_process_registers_a_single_desktop_but_cannot_see_its_credentials(
    env, tmp_path, monkeypatch, unused_tcp_port_factory
):
    _, server, _ = env
    registration_port = unused_tcp_port_factory()
    phone_port = unused_tcp_port_factory()
    reg, regkey = identity(tmp_path, "register")
    pc, pckey = identity(tmp_path, "computer")
    website, sitekey = identity(tmp_path, "site")
    phone = f"https://127.0.0.1:{phone_port}"
    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    monkeypatch.setenv("OCTOP_REMOTE_ORIGIN", phone)
    args = [
        sys.executable,
        str(ROOT / "scripts" / "phone_relay_server.py"),
        "--cert",
        str(reg),
        "--key",
        str(regkey),
        "--computer-ca",
        str(pc),
        "--register-port",
        str(registration_port),
        "--phone-port",
        str(phone_port),
    ]
    # No desktop account, application home, phone-site key or device database in the relay.
    relay_home = tmp_path / "relay"
    relay_home.mkdir()
    assets = tmp_path / "phone"
    assets.mkdir()
    for name in ASSETS:
        (assets / name).write_text("ok")
    relay_env = {"HOME": str(relay_home), "PATH": os.environ["PATH"], "OCTOP_REMOTE_ACCESS": "1"}
    if os.name == "nt":
        # Winsock needs SystemRoot even in an isolated relay subprocess.
        relay_env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
    proc = await asyncio.create_subprocess_exec(
        *args,
        cwd=relay_home,
        env=relay_env,
        stdout=asyncio.subprocess.PIPE,
    )
    try:
        line = await asyncio.wait_for(proc.stdout.readline(), 10)
        assert b"ready" in line
        from octop.infra.remote_access.relay_tls import desktop_contexts

        outbound, web = desktop_contexts(website, sitekey, reg, pc, pckey)
        assert outbound.verify_mode == ssl.CERT_REQUIRED and outbound.check_hostname
        async with (
            relay.desktop_link(
                registration_port,
                outbound,
                web,
                DeviceAccess(server.services.db),
                env[0]._octop_app.state.remote_runs,
                assets=assets,
                registration_host="127.0.0.1",
            ),
            httpx.AsyncClient(
                verify=ssl.create_default_context(cafile=str(website)), trust_env=False
            ) as browser,
        ):
            assert (await browser.get(phone + "/phone")).status_code == 200
            assert (await browser.get(phone + "/api/remote/devices")).status_code == 404
            assert (await browser.get(phone + "/api/auth/me")).status_code == 404
        assert not list(relay_home.glob("**/*.db"))
    finally:
        if proc.returncode is None:
            proc.terminate()
        await asyncio.wait_for(proc.wait(), 5)
