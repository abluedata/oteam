"""No real browser, service, workspace or credentials are used."""

from types import SimpleNamespace as NS
from unittest.mock import ANY, AsyncMock, Mock

import pytest

from octop.infra.control.browser.autofill import Credential, CredentialStore, fill
from octop.infra.control.browser.bindings import Bindings, Rejected


class MemorySecrets:
    def __init__(self):
        self.data = {}

    def get(self, key):
        return self.data.get(key)

    def put(self, key, value):
        self.data[key] = value

    def delete(self, key):
        self.data.pop(key, None)

    def get_or_create(self, key, factory):
        if key not in self.data:
            self.data[key] = factory()
        return self.data[key]


@pytest.fixture
async def setup_fill():
    page = {
        "page_id": "p",
        "name": "Portal",
        "url": "https://example.test/login",
        "resource": "db",
        "access": "control",
        "version": 1,
    }
    repo = NS(page=Mock(return_value=page), event=Mock())
    engine = NS(
        observe=AsyncMock(),
        secure_fill_protocol=1,
        fill_credentials=AsyncMock(return_value={"password": "discard me"}),
    )
    hub = Bindings(repo, lambda *args: engine)
    name = hub.prepare(1, "agent", "thread", [page])[0]["space"]
    engine.observe.return_value = {
        "space": name,
        "space_id": 42,
        "state": "paused",
        "can_fill": True,
    }
    session = await hub.current(1, "agent", "thread")
    secrets = MemorySecrets()
    store = CredentialStore(secrets)
    return hub, session, engine, repo, store, secrets


def provision(s, store, *, enabled=True):
    store.configure(1, "agent", s.page, Credential("dummy-user", "dummy-password"), enabled=enabled)


async def test_default_disabled_and_independent_resource_opt_in(setup_fill):
    hub, s, engine, _, store, _ = setup_fill
    with pytest.raises(Rejected, match="autofill_disabled"):
        await fill(hub, s, s.control_epoch, store)
    provision(s, store, enabled=False)
    with pytest.raises(Rejected, match="autofill_disabled"):
        await fill(hub, s, s.control_epoch, store)
    other = dict(s.page, page_id="other")
    store.configure(1, "agent", other, Credential("u", "p"), enabled=True)
    with pytest.raises(Rejected, match="autofill_disabled"):
        await fill(hub, s, s.control_epoch, store)
    engine.fill_credentials.assert_not_called()


async def test_fill_returns_nothing_never_submits_and_rejects_replay(setup_fill):
    hub, s, engine, repo, store, secrets = setup_fill
    provision(s, store)
    epoch = s.control_epoch
    assert await fill(hub, s, epoch, store) is None
    engine.fill_credentials.assert_awaited_once_with(
        s.space,
        42,
        expected_url=s.page["url"],
        expected_resource="db",
        username="dummy-user",
        password="dummy-password",
        submit=False,
        authorize=ANY,
    )
    assert b"dummy-password" not in b"".join(secrets.data.values())
    assert "dummy-password" not in str(repo.event.call_args_list)
    assert "dummy-password" not in str(s.public())
    assert "dummy-password" not in repr(Credential("dummy-user", "dummy-password"))
    with pytest.raises(Rejected):
        await fill(hub, s, epoch, store)
    assert engine.fill_credentials.await_count == 1


@pytest.mark.parametrize("change", ["revoke", "view", "epoch", "plugin", "manual", "task"])
async def test_authorization_and_destination_fail_closed(setup_fill, change):
    hub, s, engine, repo, store, _ = setup_fill
    provision(s, store)
    epoch = s.control_epoch
    if change == "revoke":
        repo.page.return_value = None
    elif change == "view":
        repo.page.return_value = dict(s.page, access="view", version=2)
    elif change == "epoch":
        epoch -= 1
    elif change == "plugin":
        engine.secure_fill_protocol = None
    elif change == "manual":
        engine.observe.return_value["state"] = "manual"
    else:
        engine.observe.return_value["space_id"] = 99
    with pytest.raises(Rejected):
        await fill(hub, s, epoch, store)
    engine.fill_credentials.assert_not_called()


async def test_scope_changes_corruption_and_delete_disable_credentials(setup_fill):
    _, s, _, _, store, secrets = setup_fill
    provision(s, store)
    for uid, aid, page in [
        (2, "agent", s.page),
        (1, "other", s.page),
        (1, "agent", dict(s.page, version=2)),
        (1, "agent", dict(s.page, resource="other")),
        (1, "agent", dict(s.page, url="https://other.test/login")),
    ]:
        with pytest.raises(Rejected):
            store.load(uid, aid, page)
    secrets.put(store.key(1, "agent", "p"), b"not an encrypted record")
    with pytest.raises(Rejected):
        store.load(1, "agent", s.page)
    store.delete(1, "agent", "p")
    with pytest.raises(Rejected):
        store.load(1, "agent", s.page)


async def test_revoke_during_secret_lookup_prevents_fill(setup_fill, monkeypatch):
    hub, s, engine, repo, store, _ = setup_fill
    provision(s, store)
    original = store.load

    def revoked(*args):
        result = original(*args)
        repo.page.return_value = None
        return result

    monkeypatch.setattr(store, "load", revoked)
    with pytest.raises(Rejected):
        await fill(hub, s, s.control_epoch, store)
    engine.fill_credentials.assert_not_called()


async def test_revoke_while_form_is_being_located_prevents_disclosure(setup_fill):
    hub, s, engine, _, store, _ = setup_fill
    provision(s, store)

    async def attempt(*args, authorize, **kwargs):
        store.set_enabled(1, "agent", s.page, False)
        await authorize()
        pytest.fail("disabled credential released")

    engine.fill_credentials.side_effect = attempt
    with pytest.raises(Rejected):
        await fill(hub, s, s.control_epoch, store)


@pytest.mark.parametrize("state", ["ready", "paused", "popup", "manual"])
async def test_only_explicitly_eligible_hidden_form_can_be_filled(setup_fill, state):
    hub, s, engine, _, store, _ = setup_fill
    provision(s, store)
    engine.observe.return_value.update(state=state, can_fill=False)
    with pytest.raises(Rejected):
        await fill(hub, s, s.control_epoch, store)
    engine.fill_credentials.assert_not_called()


async def test_copying_ciphertext_cannot_change_owner(setup_fill):
    _, s, _, _, store, secrets = setup_fill
    provision(s, store)
    secrets.put(store.key(2, "agent", "p"), secrets.get(store.key(1, "agent", "p")))
    with pytest.raises(Rejected):
        store.load(2, "agent", s.page)


@pytest.mark.parametrize("error", [RuntimeError, Rejected])
async def test_plugin_exception_is_not_returned_or_logged(setup_fill, caplog, error):
    hub, s, engine, repo, store, _ = setup_fill
    provision(s, store)
    engine.fill_credentials.side_effect = (
        Rejected(500, "dummy-password") if error is Rejected else error("dummy-password")
    )
    with pytest.raises(Rejected, match="autofill_unavailable") as caught:
        await fill(hub, s, s.control_epoch, store)
    assert caught.value.__suppress_context__
    assert caught.value.__cause__ is None
    assert "dummy-password" not in caplog.text
    assert "dummy-password" not in str(repo.event.call_args_list)
