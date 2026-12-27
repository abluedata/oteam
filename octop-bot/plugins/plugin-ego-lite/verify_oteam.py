"""Exercise a disposable Oteam and the real vendor CLI, without LLM or credentials."""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import logging
import os
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from main import browser_cli

ROOT = Path(__file__).resolve().parent


def upgrade_fixture() -> bytes:
    source = ROOT / "tests/fixtures/legacy/0.3.0"
    buf = BytesIO()
    with ZipFile(buf, "w") as archive:
        for name in ("plugin.yaml", "main.py", "bridge.js"):
            archive.write(source / name, name)
    return buf.getvalue()


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/selected/"):
            self.send_response(204)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        data = (ROOT / "tests/fixtures/dm-canvas.html").read_bytes()
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


async def terminal(cmd, code=""):
    cli = browser_cli()
    assert cli, "ego-browser is not installed"
    proc = await asyncio.create_subprocess_exec(
        cli,
        cmd,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )
    stdout, _ = await asyncio.wait_for(proc.communicate(code.encode()), 35)
    assert not proc.returncode, stdout[:280]
    return stdout.decode()


async def exercise(home, url, *, single_space=False):
    from octop_harness.plugins import PluginRegistry
    from tests.support.app import octop_client
    from tests.support.auth import auth_header, bootstrap_admin, create_agent, seed_openai_provider
    from tests.support.ego_browser import ask_browser_members, browser_chat_note

    from octop.infra.agents.acp.plugins_mcp import plugin_tools
    from octop.infra.agents.acp.turn import attach_managed_turn
    from octop.infra.agents.middleware.team_dispatch import CONFIG_KEY

    async with octop_client(home, patch_llm=True) as (client, server):
        await bootstrap_admin(client, home)
        auth = await auth_header(client)
        await seed_openai_provider(client, auth)

        async def api(method, path, **kwargs):
            response = await client.request(method, "/api/" + path, headers=auth, **kwargs)
            if response.status_code >= 400:
                print("HTTP", response.status_code, response.text[:130])
            response.raise_for_status()
            return response.json() if response.content else None

        await api(
            "POST",
            "plugins/upload",
            files={"file": ("previous.zip", upgrade_fixture(), "application/zip")},
        )
        import yaml

        version = yaml.safe_load((ROOT / "plugin.yaml").read_text(encoding="utf-8"))["version"]
        archive = ROOT / f"dist/plugin-ego-lite-{version}.zip"
        await api(
            "POST",
            "plugins/upload",
            data={"force": "true"},
            files={"file": (archive.name, archive.read_bytes(), "application/zip")},
        )
        aid = (await api("GET", "octop-bot/workspace"))["chief_id"]
        manager = server.app_runtime.agent_registry
        uid = manager.get_row(aid).user_id
        tid = "local-check"
        server.services.thread_repo.insert(
            thread_id=tid,
            agent_id=aid,
            user_id=uid,
            channel_type="dashboard",
            session_key=f"{aid}:dashboard:{uid}:dm",
        )
        base = "browser/ego/"
        page = await api(
            "POST",
            base + "pages",
            json={"name": "本地验收", "url": url, "resource": "达梦-manager--生产vpc-2"},
        )
        grant = {**page, "agent_id": aid, "access": "control"}
        catalog = await api("GET", base + "catalog", params={"agent_id": aid})
        assert catalog["setup_issue"] is None
        assert catalog["autofill_available"] is (os.name == "posix")
        print("PASS passive CLI, Skill and platform capability checks")
        await api("PUT", base + "grants", json=grant)
        # Build the real managed runner's skill directory under the disposable home.
        runner_workspace = home / "runner-check"
        runner_config = manager._managed_harness_config(
            manager.get_row(aid),
            cfg=manager.get_config(aid),
            harness_workspace=runner_workspace,
            backend={"type": "filesystem", "root_dir": "/", "virtual_mode": True},
            forced_runner="antigravity",
        )
        from types import SimpleNamespace

        from deepagents.backends.filesystem import FilesystemBackend
        from octop_harness.backends.workspace import BackendWorkspace
        from octop_harness.skills.catalog import list_skill_summaries

        from octop.infra.control.browser.skill import sync_browser_skill

        ws = BackendWorkspace(
            FilesystemBackend(root_dir=str(runner_workspace), virtual_mode=True),
            runner_workspace,
            system_files_path=".octop",
        )
        await sync_browser_skill(
            manager._repos,
            manager.get_row(aid),
            SimpleNamespace(workspace=ws, config=runner_config),
            manager.get_config(aid),
        )
        official = Path.home() / ".agents/skills/ego-browser/SKILL.md"
        assert (
            await ws.adownload_bytes(".agents/skills/ego-browser/SKILL.md") == official.read_bytes()
        )
        summaries = await list_skill_summaries(ws, skills_dir=runner_config.skills_dir)
        assert any(s["slug"] == "ego-browser" and s["enabled"] for s in summaries)
        print("PASS scoped runner catalog lists the unmodified official Skill")
        assert not PluginRegistry().get("plugin-ego-lite").tools
        assert not any(
            t.name.startswith("ego_") for t in plugin_tools(manager, manager.get_config(aid))
        )

        async def note(runner):
            req = manager._prepare_stream_request(
                aid, {"thread_id": tid, "user": str(uid), "configurable": {}}
            )
            with patch.object(manager, "effective_managed_runner", return_value=runner):
                await attach_managed_turn(manager, aid, req)
            return req["configurable"]["acp_prompt_note" if runner else CONFIG_KEY]

        native = await browser_chat_note(
            client, auth, manager, aid, tid, "Check the test portal using ego-lite."
        )
        acp = await note("antigravity")
        assert native.splitlines()[-1] == acp.splitlines()[-1]
        entry = json.loads(acp.splitlines()[-1])[0]
        assert entry["url"] == url and "ego-browser skill" in acp and "ego-browser nodejs" in native
        assert "[ego-browser:skill] end of guide" in await terminal("skill")
        print(
            "PASS ZIP, Xiao O native + ACP turn instructions, no plugin tools, direct vendor guide"
        )
        scope = {"agent_id": aid, "thread_id": tid, "discover": True}

        async def session():
            return (await api("GET", base + "state", params=scope))["session"]

        async def control(s, action):
            return await api(
                "POST",
                path + "/control",
                json={"action": action, "control_epoch": s["control_epoch"]},
            )

        async def frame():
            data = await api("GET", path + "/frame")
            content = base64.b64decode(data["image"], validate=True)
            assert content.startswith(b"\x89PNG") and len(content) > 1000
            return content

        name = json.dumps(entry["space"])
        use = "const task=await useTaskSpace(" + name + ');const page=task.page("p1");'

        async def run(code):
            return await terminal("nodejs", code)

        async def open_fixture(space):
            # On macOS a first goto from the Chrome new-tab page can wait indefinitely
            # for load. Wait for the loopback fixture itself, independent of chrome://.
            return await run(
                "const task=await createTaskSpace(" + space + ");"
                'const page=task.page("p1");'
                'const nav=await page.cdp("Page.navigate",{url:' + json.dumps(url) + "});"
                "if(nav.errorText) throw new Error(nav.errorText);"
                'await page.waitForFunction(()=>document.title==="达梦本地验收");'
                "console.log(await page.snapshot())"
            )

        assert await session() is None
        try:
            snap = await open_fixture(name)
            assert "生产vpc-20" in snap
            s = await session()
            assert s and s["state"] == "ready", s
            path = base + "bindings/" + s["session_id"]
            await run(
                use
                + """await page.evaluate(()=>{const p=document.createElement("input");
                p.type="password";p.id="private-input";document.body.append(p)})"""
            )
            assert (await session())["state"] == "paused"
            assert (await client.get("/api/" + path + "/frame", headers=auth)).status_code == 409
            await run(
                use
                + """await page.evaluate(()=>document.getElementById("private-input").remove())"""
            )
            assert (await session())["state"] == "ready"
            print("PASS visible password field hides the preview")
            snap = await run(use + "console.log(await page.snapshot())")
            first = await frame()
            # The CLI has used both @123 and [ref=123] in snapshots.
            assert "searchbox" in snap
            filtered = await run(
                use
                + 'await page.fill("loc=role:searchbox",'
                + json.dumps(entry["resource"])
                + ");console.log(await page.snapshot())"
            )
            assert "生产vpc-20" not in filtered and "访问" in filtered
            assert first != await frame()
            reviewer = await create_agent(client, auth, name="Reviewer")
            member_grant = {**grant, "agent_id": reviewer}
            await api("PUT", base + "grants", json=member_grant)
            reviewer_ws = manager.get_agent(reviewer).workspace
            assert (
                await reviewer_ws.adownload_bytes("skills/ego-browser/SKILL.md")
                == official.read_bytes()
            )
            print("PASS running reviewer receives the official Skill on grant")
            peers = await ask_browser_members(server.app_runtime, aid, tid, [reviewer])
            _, member_note = peers[reviewer]
            member = json.loads(member_note.splitlines()[-1])[0]
            assert member["space"] != entry["space"]
            if not single_space:
                member_name = json.dumps(member["space"])
                independent = await open_fixture(member_name)
                assert "生产vpc-20" in independent
                state = await api("GET", base + "state", params=scope)
                assert state["session"]["session_id"] == s["session_id"]
                assert [m["agent_id"] for m in state["members"]] == [reviewer]
                assert state["members"][0]["session_id"] != s["session_id"]
                await run(
                    "const task=await useTaskSpace("
                    + member_name
                    + ");await task.finish({keep:[]})"
                )
                print(
                    "PASS ask_agent peer has a separate live Space and appears in the parent panel"
                )
            s = await session()
            assert s["can_handoff"], s
            (target,) = await api("GET", path + "/targets")
            assert target["agent_id"] == reviewer
            moved = await api(
                "POST",
                path + "/handoff",
                json={
                    "target_agent_id": reviewer,
                    "grant_version": target["grant_version"],
                    "control_epoch": s["control_epoch"],
                },
            )
            assert (await client.get("/api/" + path + "/frame", headers=auth)).status_code == 404
            assert await session() is None
            assert entry["space"] not in await note(None)
            aid, tid, grant = reviewer, moved["thread_id"], member_grant
            scope = {"agent_id": aid, "thread_id": tid, "discover": True}
            path = base + "bindings/" + moved["session_id"]
            resumed = json.loads((await note("antigravity")).splitlines()[-1])[0]
            assert resumed == {**entry, "resume": True}
            instruction = await browser_chat_note(
                client, auth, manager, aid, tid, "Verify the selected resource in the open tab."
            )
            assert json.loads(instruction.splitlines()[-1]) == [resumed]
            print("PASS chat WebSocket routes the next instruction to the new private thread")
            assert (await session())["session_id"] == moved["session_id"]
            filtered = await run(use + "console.log(await page.snapshot())")
            assert "生产vpc-20" not in filtered and "访问" in filtered
            print("PASS same live tab, old binding rejected, new agent retains the filter")
            assert "button" in filtered
            await run(
                use
                + """const popup=page.waitForEvent("popup");
                await page.click("loc=role:button[name='访问']");
                await(await popup).waitForLoadState()"""
            )
            s = await session()
            assert s["state"] == "popup", s
            assert (await client.get("/api/" + path + "/frame", headers=auth)).status_code == 409
            s = await control(s, "show")
            assert s["state"] == "ready", s
            canvas = await frame()
            assert canvas != first
            print(
                "PASS direct CLI snapshots, fill and click between panel previews, popup consent and canvas",
                len(canvas),
            )
            if not single_space:
                manual = await control(s, "take")
                assert manual["state"] == "manual" and (await session())["state"] == "manual"
                assert (
                    await client.get("/api/" + path + "/frame", headers=auth)
                ).status_code == 409
                s = await control(manual, "release")
                assert s["state"] == "popup", s
                await run(use + "await task.handOff()")
                s = await session()
                assert s["state"] == "manual"
                await control(s, "release")
                print("PASS panel takeover and official handOff, hidden preview, user return")
            await api("PUT", base + "grants", json={**grant, "access": "deny"})
            assert (await client.get("/api/" + path + "/frame", headers=auth)).status_code == 403
            assert await session() is None
            assert entry["space"] not in await note("antigravity")
            print("PASS live permission revocation")
        finally:
            await run("const task=await useTaskSpace(" + name + ");await task.finish({keep:[]})")
        await api("DELETE", "plugins/plugin-ego-lite")
        print("PASS direct finish and uninstall")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--single-space",
        action="store_true",
        help="Check handoff in one live space without opening a peer space or taking manual control.",
    )
    args = parser.parse_args()
    with (
        tempfile.TemporaryDirectory() as tmp,
        ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as http,
    ):
        os.environ.update(OCTOP_HOME=tmp, OCTOP_PORTAL_ORIGIN="")
        threading.Thread(target=http.serve_forever, daemon=True).start()
        try:
            asyncio.run(
                exercise(
                    Path(tmp),
                    f"http://localhost:{http.server_port}/",
                    single_space=args.single_space,
                )
            )
        finally:
            http.shutdown()
            logging.shutdown()
