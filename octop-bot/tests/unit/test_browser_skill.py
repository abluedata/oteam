"""Verify workspace reads through the same security boundary as the live catalog."""

from pathlib import Path
from types import SimpleNamespace as NS

from deepagents.backends.filesystem import FilesystemBackend
from octop_harness.backends.workspace import BackendWorkspace
from octop_harness.skills.catalog import list_skill_summaries

from octop.infra.control.browser.skill import sync_browser_skill


async def test_official_skill_readable_by_scoped_catalog(tmp_path, monkeypatch):
    source = tmp_path / ".agents/skills/ego-browser"
    source.mkdir(parents=True)
    manifest = source / "SKILL.md"
    manifest.write_text("---\nname: ego-browser\ndescription: official\n---\nego-browser skill\n")
    other = source.parent / "other"
    other.mkdir()
    (other / "SKILL.md").write_text("unrelated")
    root = tmp_path / "scoped"
    root.mkdir()
    ws = BackendWorkspace(
        FilesystemBackend(root_dir=str(root), virtual_mode=True), root, system_files_path=".octop"
    )
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    agent = NS(workspace=ws, config=NS(managed_runner="antigravity"))
    row = NS(user_id=1, agent_id="xiao-o")
    access = [{"access": "control"}]
    repos = NS(
        settings_repo=NS(get=lambda _: row.agent_id), browser_access=NS(pages=lambda *_: access)
    )

    def sync():
        return sync_browser_skill(repos, row, agent, {})

    dest = ".agents/skills/ego-browser/SKILL.md"
    await sync()
    assert await ws.adownload_bytes(dest) == manifest.read_bytes()
    assert not await ws.aexists(".agents/skills/other/SKILL.md")
    summaries = await list_skill_summaries(ws, skills_dir=[".agents/skills"])
    assert any(s["slug"] == "ego-browser" and s["enabled"] for s in summaries)
    manifest.write_text(manifest.read_text() + "new version\n")
    await sync()
    assert await ws.adownload_bytes(dest) == manifest.read_bytes()
    await ws.awrite_text(dest, "local changes")
    await sync()
    assert await ws.aread_text(dest) == "local changes"
    access.clear()
    await sync()
    assert await ws.aread_text(dest) == "local changes"
