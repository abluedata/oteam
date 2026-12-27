"""Only an authenticated view on the agent's own official TaskSpace."""

from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, Mock

import pytest

from octop.infra.control.browser.bindings import Bindings, Rejected


@pytest.fixture
def panel():
    page = {
        "page_id": "a",
        "url": "https://example.org/",
        "resource": "demo",
        "name": "Example",
        "access": "control",
        "version": 1,
    }
    repo = NS(pages=Mock(return_value=[page]), page=Mock(return_value=page), event=Mock())
    engine = NS(observe=AsyncMock(), take=AsyncMock(), release=AsyncMock())
    hub = Bindings(repo, lambda uid, aid, tid: engine if (uid, aid, tid) == (1, "a", "t") else None)
    name = hub.prepare(1, "a", "t", [page])[0]["space"]
    engine.observe.return_value = {"space": name, "space_id": 42, "state": "ready"}
    return hub, engine, repo, name


async def test_discovers_only_expected_space(panel):
    hub, engine, repo, name = panel
    assert await hub.current(1, "a", "other", discover=True) is None
    assert await hub.current(1, "a", "t", discover=False) is None
    engine.observe.assert_not_called()
    for invalid in (None, [], "unrelated"):
        engine.observe.return_value["space"] = invalid
        assert await hub.current(1, "a", "t", discover=True) is None
    engine.observe.return_value["space"] = name
    s = await hub.current(1, "a", "t", discover=True)
    assert s.public()["state"] == "ready"
    assert name not in str(s.public()) and "https" not in str(s.public())
    with pytest.raises(Rejected, match="unknown_session"):
        hub.get(99, s.session_id)
    assert hub.prepare(1, "a", "t", repo.pages())[0]["space"] == name
    assert hub.prepare(1, "a", "other", repo.pages())[0]["space"] != name


async def test_human_ownership_and_replay(panel):
    hub, engine, repo, name = panel
    s = await hub.current(1, "a", "t", discover=True)
    epoch = s.control_epoch
    await hub.control(s, "take", epoch)
    engine.take.assert_awaited_once_with(name, 42)
    assert s.state == "manual"
    with pytest.raises(Rejected):
        await hub.frame(s)
    with pytest.raises(Rejected):
        await hub.control(s, "release", epoch)
    engine.release.assert_not_called()
    await hub.control(s, "release", s.control_epoch)
    engine.release.assert_awaited_once_with(name, 42)
    assert s.state == "ready"
    engine.observe.return_value["state"] = "manual"
    assert (await hub.current(1, "a", "t")).state == "manual"
    engine.observe.return_value = {}
    assert await hub.current(1, "a", "t") is None
    with pytest.raises(Rejected):
        hub.get(1, s.session_id)


async def test_unapproved_tab_requires_fresh_confirmation(panel):
    hub, engine, repo, name = panel
    engine.observe.return_value.update(state="popup", candidate="abc")
    s = await hub.current(1, "a", "t", discover=True)
    with pytest.raises(Rejected):
        await hub.frame(s)
    before = s.control_epoch
    engine.observe.return_value["candidate"] = "def"
    await hub.current(1, "a", "t")
    with pytest.raises(Rejected):
        await hub.control(s, "show", before)
    engine.observe.return_value.update(state="ready")
    await hub.control(s, "show", s.control_epoch)
    assert s.approved == "def"
    engine.observe.return_value.update(state="paused", candidate="")
    await hub.current(1, "a", "t")
    with pytest.raises(Rejected):
        await hub.frame(s)


async def test_revoke_while_screenshot_in_flight(panel):
    hub, engine, repo, name = panel
    s = await hub.current(1, "a", "t", discover=True)

    async def revoke(*args, **kwargs):
        repo.page.return_value = None
        return {
            "space": name,
            "space_id": 42,
            "state": "ready",
            "image": "secret",
            "mime": "image/png",
        }

    engine.observe.side_effect = revoke
    with pytest.raises(Rejected, match="revoked"):
        await hub.frame(s)
    assert s.session_id not in hub.sessions
    assert "secret" not in str(repo.event.call_args_list)


async def test_view_downgrade_disables_takeover_and_stale_grants(panel):
    hub, engine, repo, name = panel
    s = await hub.current(1, "a", "t", discover=True)
    repo.page.return_value = dict(repo.page.return_value, access="view", version=2)
    assert hub.get(1, s.session_id).page["access"] == "view"
    with pytest.raises(Rejected, match="read_only"):
        await hub.control(s, "take", s.control_epoch)
    engine.take.assert_not_called()
    repo.page.return_value = dict(repo.page.return_value, access="control", version=3)
    with pytest.raises(Rejected, match="revoked"):
        hub.get(1, s.session_id)


async def test_missing_or_changed_task_never_reused(panel):
    hub, engine, repo, name = panel
    s = await hub.current(1, "a", "t", discover=True)
    engine.observe.return_value.update(space_id=77, image="other")
    with pytest.raises(Rejected):
        await hub.frame(s)
    assert s.session_id not in hub.sessions


def _popup(panel):
    _, engine, repo, _ = panel
    engine.continuous_protocol = 1
    repo.page.return_value["continuous"] = True
    engine.observe.return_value.update(
        state="popup",
        candidate="abc",
        candidate_url="https://example.org/",
        candidate_resource="demo",
        sensitive=False,
    )
    return engine.observe.return_value


@pytest.mark.parametrize(
    "change",
    [
        {"candidate_url": "https://example.org/other"},
        {"candidate_url": "https://example.org.evil.invalid/"},
        {"candidate_resource": "other"},
        {"sensitive": True},
        {"sensitive": None},
        {"state": "manual"},
        {"state": "paused"},
    ],
)
async def test_no_inheritance_outside_grant(panel, change):
    hub, engine, _, _ = panel
    _popup(panel).update(change)
    s = await hub.current(1, "a", "t")
    assert not s.approved and engine.observe.await_count == 1


async def test_inherit_verified_tab_once(panel):
    hub, engine, repo, name = panel
    popup = _popup(panel)
    engine.observe.side_effect = [popup, dict(popup, state="ready")]
    s = await hub.current(1, "a", "t")
    assert s.state == "ready" and s.approved == "abc"
    assert all(c.kwargs["resources"] == {name: "demo"} for c in engine.observe.await_args_list)
    assert engine.observe.await_args.kwargs["approved"] == "abc"
    repo.event.assert_called_with(1, "a", "show", "ok", policy_version=1)


async def test_old_panel_cannot_inherit_or_receive_resource_metadata(panel):
    hub, engine, _, _ = panel
    _popup(panel)
    del engine.continuous_protocol
    s = await hub.current(1, "a", "t")
    assert s.state == "popup" and not s.approved
    assert engine.observe.await_count == 1
    assert "resources" not in engine.observe.await_args.kwargs


async def test_inheritance_rechecks_candidate_and_revocation(panel):
    hub, engine, repo, _ = panel
    popup = _popup(panel)
    engine.observe.side_effect = [popup, dict(popup, state="ready", candidate="changed")]
    s = await hub.current(1, "a", "t")
    assert s.state == "paused" and not s.approved
    repo.page.return_value = None
    with pytest.raises(Rejected, match="revoked"):
        await hub.current(1, "a", "t")


@pytest.mark.parametrize("continuous", [True, False])
async def test_no_automatic_replay_or_legacy_upgrade(panel, continuous):
    hub, engine, repo, _ = panel
    _popup(panel)
    repo.page.return_value["continuous"] = continuous
    s = await hub.current(1, "a", "t")
    await hub.current(1, "a", "t")
    assert not s.approved
    attempts = [c.kwargs.get("approved") for c in engine.observe.await_args_list]
    assert attempts == ([None, "abc", ""] if continuous else [None, ""])
