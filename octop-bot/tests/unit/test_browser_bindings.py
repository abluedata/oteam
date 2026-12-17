import asyncio

import pytest

from octop.infra.control.browser.bindings import Bindings, Rejected


class Access:
    access = "control"
    version = 1

    def page(self, uid, aid, pid):
        if (uid, aid, pid) == (7, "a", "dm") and self.access != "deny":
            return {
                "page_id": pid,
                "access": self.access,
                "version": self.version,
                "resource": "test",
                "name": "DM",
                "url": "https://example.com/",
            }
        return None

    def event(self, *args, **kwargs):
        pass


@pytest.fixture
def setup():
    calls = []
    access = Access()

    async def dispatch(op, **kw):
        calls.append(op)
        return {
            "ok": True,
            "matched": True,
            "popup_url": "https://example.com/vnc",
            "frame_id": "f",
            "width": 20,
            "height": 30,
            "image": "AAA",
            "mime": "image/png",
            "tab_id": "p",
        }

    return Bindings(access, lambda uid, aid, tid: dispatch if tid == "t" else None), access, calls


async def test_confirm_and_handover(setup):
    hub, _, calls = setup
    s = await hub.open(7, "a", "t", "dm")
    assert s.state == "confirm" and calls == ["open", "locate"]
    assert await hub.open(7, "a", "t", "dm") is s
    epoch = s.control_epoch
    await hub.control(s, "confirm", epoch)
    with pytest.raises(Rejected):
        await hub.control(s, "confirm", epoch)
    assert calls.count("activate") == 1
    await hub.control(s, "take", s.control_epoch)
    await hub.frame(s)
    action = {
        "op": "click",
        "action_id": "1",
        "x": 2,
        "y": 3,
        "control_epoch": s.control_epoch,
        "page_revision": s.page_revision,
        "frame_id": "f",
    }
    await hub.input(s, action)
    await hub.input(s, action)
    assert calls.count("click") == 1
    await hub.control(s, "release", s.control_epoch)
    with pytest.raises(Rejected):
        await hub.input(s, {**action, "action_id": "2"})
    assert calls.count("click") == 1


async def test_revocation_and_scope(setup):
    hub, access, calls = setup
    with pytest.raises(Rejected):
        await hub.open(8, "a", "t", "dm")
    with pytest.raises(Rejected):
        await hub.open(7, "a", "bad", "dm")
    access.access = "view"
    with pytest.raises(Rejected):
        await hub.open(7, "a", "t", "dm")
    assert calls == []
    access.access = "control"
    s = await hub.open(7, "a", "t", "dm")
    forgotten: list[str] = []
    s.engine.forget = forgotten.append
    access.version += 1
    with pytest.raises(Rejected):
        await hub.control(s, "confirm", s.control_epoch)
    assert forgotten == [s.session_id]
    assert "activate" not in calls


async def test_takeover_discards_waiting_action(setup):
    hub, _, calls = setup
    s = await hub.open(7, "a", "t", "dm")
    await hub.control(s, "confirm", s.control_epoch)
    await hub.control(s, "vision", s.control_epoch, True)
    await hub.frame(s, model=True)
    async with s.lock:
        task = asyncio.create_task(
            hub.input(
                s,
                {
                    "op": "click",
                    "x": 1,
                    "y": 2,
                    "action_id": "x",
                    "frame_id": "f",
                    "control_epoch": s.control_epoch,
                    "page_revision": s.page_revision,
                },
                model=True,
            )
        )
        await asyncio.sleep(0)
        await hub.control(s, "take", s.control_epoch)
    with pytest.raises(Rejected):
        await task
    assert "click" not in calls


async def test_downgrade_can_only_view_existing_ready_page(setup):
    hub, access, calls = setup
    s = await hub.open(7, "a", "t", "dm")
    await hub.control(s, "confirm", s.control_epoch)
    await hub.control(s, "vision", s.control_epoch, True)
    access.version += 1
    access.access = "view"
    assert hub.current(7, "a", "t").public()["access"] == "view"
    assert (await hub.frame(s))["width"] == 20
    assert not s.allow_vision
    with pytest.raises(Rejected):
        await hub.control(s, "take", s.control_epoch)
    access.access = "deny"
    with pytest.raises(Rejected):
        await hub.frame(s)


async def test_popup_origin_verified_at_host(setup):
    hub, access, calls = setup

    async def unexpected(op, **args):
        return {"ok": True, "popup_url": "https://wrong.example/"}

    hub.resolve = lambda *_: unexpected
    s = await hub.open(7, "a", "t", "dm")
    await hub.control(s, "confirm", s.control_epoch)
    assert s.state == "paused" and not s.popup


async def test_manual_review_and_named_wait(setup):
    hub, _, _ = setup
    s = await hub.open(7, "a", "t", "dm")
    s.steps = [{"kind": "menu", "value": "视图"}, {"kind": "wait", "value": "核对结果"}]
    await hub.control(s, "confirm", s.control_epoch)
    await hub.control(s, "take", s.control_epoch)
    await hub.control(s, "advance", s.control_epoch)
    assert s.public()["next_step"] == "核对结果" and s.state == "manual"
    await hub.control(s, "release", s.control_epoch)
    assert not s.public()["next_step"] and s.state == "ready"


async def test_login_dock_is_manual_and_keeps_screen_private(setup):
    hub, access, calls = setup
    s = await hub.open(7, "a", "t", "dm")
    box = {"left": 308, "top": 140, "width": 972, "height": 610}
    with pytest.raises(Rejected):
        await hub.dock_login(s, s.control_epoch, box)
    s.update("login", "untrusted_page")
    epoch = s.control_epoch
    await hub.dock_login(s, epoch, box)
    assert calls[-1] == "dock_login" and s.state == "login" and not s.allow_vision
    with pytest.raises(Rejected):
        await hub.dock_login(s, epoch, box)
    with pytest.raises(Rejected):
        await hub.frame(s)
    with pytest.raises(Rejected):
        await hub.frame(s, model=True)
    access.access = "deny"
    with pytest.raises(Rejected):
        await hub.dock_login(s, s.control_epoch, box)
    assert calls.count("dock_login") == 1
