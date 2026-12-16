import pytest
from pydantic import ValidationError

from octop.infra.control.browser.policy import BrowserPageDraft
from octop.infra.control.browser.shortcuts import BrowserStep, ShortcutDraft, mandatory_steps
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import RepoBundle
from octop.infra.errors import OctopError


def test_revision_history_revert_and_revoke(tmp_path):
    pool = SqlitePool(tmp_path / "shortcuts.db")
    run_migrations(pool)
    repos = RepoBundle.from_pool(pool)
    uid = repos.user_repo.create(username="a", role="admin")
    repos.agent_repo.create(agent_id="bot", user_id=uid, name="bot")
    store = repos.browser_access
    pid = store.add_page(
        BrowserPageDraft(name="portal", url="https://portal.example/app", resource="prod-db")
    )
    store.grant(uid, "bot", pid, "control")
    template = ShortcutDraft(name="Open portal", page_id=pid, steps=mandatory_steps(True))
    sid = store.save(uid, "bot", template)["shortcut_id"]
    original = store.shortcuts(uid)[0]
    draft = template.model_copy(deep=True)
    draft.steps.append(BrowserStep(kind="menu", value="视图"))
    assert store.save(uid, "bot", draft, sid, 1)["version"] == 2
    assert store.shortcut(uid + 1, sid) is None
    with pytest.raises(OctopError) as err:
        store.save(uid, "bot", draft, sid, 1)
    assert err.value.status == 409
    assert store.history(uid, "bot", sid)[1] == original
    assert store.save(uid, "bot", template, sid, 2)["steps"] == original["steps"]
    store.grant(uid, "bot", pid, "view")
    with pytest.raises(OctopError) as err:
        store.save(uid, "bot", None, sid, 3)
    assert err.value.status == 403
    store.grant(uid, "bot", pid, "control")
    store.save(uid, "bot", None, sid, 3)
    store.grant(uid, "bot", pid, "control")
    assert not store.shortcuts(uid)
    local_pid = store.add_page(BrowserPageDraft(name="local", url="http://127.0.0.1:8000/"))
    store.grant(uid, "bot", local_pid, "control")
    copy = ShortcutDraft(name="test", page_id=local_pid, steps=[BrowserStep(kind="open")])
    assert store.save(uid, "bot", copy)["version"] == 1
    assert store.shortcuts(uid)[0]["page_id"] == local_pid
    pool.close()


def test_template_cannot_skip_confirmation_or_embed_code():
    draft = ShortcutDraft(name="Open portal", page_id="portal", steps=mandatory_steps(True))
    assert draft.matches("prod")
    draft.steps.pop(3)
    assert not draft.matches("prod")
    for step in [
        {"kind": "script"},
        {"kind": "menu", "value": "alert(1)"},
        {"kind": "menu", "value": "<script>"},
        {"kind": "open", "value": "alternate"},
        {"kind": "login", "password": "123"},
    ]:
        with pytest.raises(ValidationError):
            BrowserStep.model_validate(step)
