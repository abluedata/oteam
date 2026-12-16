import pytest
from pydantic import ValidationError

from octop.infra.control.browser.policy import BrowserPageDraft
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import RepoBundle
from octop.infra.users.identity import User


@pytest.fixture
def setup(tmp_path):
    pool = SqlitePool(tmp_path / "browser.db")
    run_migrations(pool)
    repos = RepoBundle.from_pool(pool)
    uid = repos.user_repo.create(username="a", role="user", permissions=["browser"])
    admin = repos.user_repo.create(username="b", role="admin")
    repos.agent_repo.create(agent_id="bot", user_id=uid, name="bot")
    repos.agent_repo.create(agent_id="other", user_id=uid, name="other")
    yield (
        repos,
        User(uid, "a", "user", None, permissions=["browser"]),
        User(admin, "b", "admin", None),
    )
    pool.close()


def test_exact_scope_and_revocation(setup):
    repos, user, admin = setup
    access = repos.browser_access
    uid = user.id
    assert access.pages(uid, "bot") == []
    assert access.catalog(user, "bot")["pages"] == []
    pid = access.add_page(
        BrowserPageDraft(name="portal", url="https://portal.example/app", resource="prod-db")
    )
    assert access.catalog(admin, "bot")["pages"][0]["access"] == "deny"
    assert access.set_grant(admin.id, "bot", pid, "view") == 1
    assert access.page(uid, "bot", pid)["access"] == "view"
    assert access.page(admin.id, "bot", pid) is None
    assert access.page(uid, "other", pid) is None
    assert access.shortcuts(uid) == []
    same_host = access.add_page(
        BrowserPageDraft(
            name="test", url=access.page(uid, "bot", pid)["url"], resource="test"
        )
    )
    assert access.page(uid, "bot", same_host) is None
    assert access.grant(uid, "bot", pid, "deny") == 2
    assert access.page(uid, "bot", pid) is None
    assert access.grant(uid, "bot", pid, "control") == 3
    assert access.page(uid, "bot", pid)["version"] == 3
    repos.agent_repo.set_enabled("bot", False)
    assert access.page(uid, "bot", pid) is None
    repos.agent_repo.set_enabled("bot", True)
    repos.user_repo.set_permissions(uid, [])
    assert access.page(uid, "bot", pid) is None


@pytest.mark.parametrize(
    "url",
    [
        "javascript:alert(1)",
        "http://example.com",
        "https://user:pass@example.com",
        "https://example.com/#/secret?token=x",
        "https://example.com/?token=x",
        "https://example.com:90000",
        "https://example.com./",
    ],
)
def test_no_unsafe_targets(url):
    with pytest.raises(ValidationError):
        BrowserPageDraft(name="test", url=url)


def test_audit_allowlist_and_user_isolation(setup):
    repos, user, admin = setup
    access = repos.browser_access
    access.event(user.id, "bot", "text", "password=1234", policy_version=2, duration_ms=9)
    access.event(user.id, "bot", "Cookie: token=123", "ok")
    events = access.catalog(user, "bot")["events"]
    assert [e["action"] for e in events] == ["unknown", "text"]
    assert "123" not in str([(e["status"], e["action"]) for e in events])
    assert events[1]["policy_version"] == 2 and events[1]["duration_ms"] == 9
    assert access.catalog(admin, "bot")["events"] == []
    assert access.catalog(user, "other")["events"] == []


def test_manual_advance_is_audited(setup):
    repos, user, _ = setup
    access = repos.browser_access
    access.event(user.id, "bot", "advance", "ok")
    assert access.catalog(user, "bot")["events"][0]["action"] == "advance"
