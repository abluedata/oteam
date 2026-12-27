"""Exercise real private-task SQL. Only run against a disposable PostgreSQL database."""

import pytest

from octop.infra.db.pool import PostgresPool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.organization.personal_panel import PanelImageUpload, PanelTarget
from tests.integration.test_postgresql_control_plane import _conninfo, _reset_public_schema
from tests.support.postgresql import requires_postgresql
from tests.unit.organization import test_dispatch_proposals as proposals
from tests.unit.organization import test_message_links as links

pytestmark = [requires_postgresql, pytest.mark.postgresql]
personal_chat = links.personal_chat
drafts = proposals.drafts


@pytest.fixture
def env(tmp_path):
    db = PostgresPool(_conninfo())
    _reset_public_schema(db)
    yield from links.message_environment(tmp_path, db)


def test_pg_upload_expiry_is_scoped_and_new_upload_is_bound_to_owner(env):
    _, _, db, users = env
    settings = SettingsRepo(db)
    settings.set("private-upload:expired", "000000000000\nold")
    settings.set("dispatch:proposal:external", "000000000000\nold")
    target = PanelTarget(source_id="example", task_id="task", expert_id="doc")
    owner = users["xiaoli"]
    path = "inbound/photo.png"
    upload = target.issue(db, owner, path, "image/png", "sample")
    image = PanelImageUpload(workspace_path=path, media_type="image/png", upload_id=upload)
    assert settings.get("private-upload:expired") is None
    assert settings.get("dispatch:proposal:external") is not None
    assert settings.get(target.upload_key(owner, image)).endswith("\nsample")
    assert settings.get(target.upload_key(users["xiaozhang_demo"], image)) is None


def test_pg_revised_draft_cleans_only_expired_proposals_and_rejects_old_card(drafts):
    settings = SettingsRepo(drafts.db)
    settings.set("dispatch:proposal:expired", "000000000000\nold")
    settings.set("private-upload:still-needed", "000000000000\nold")
    card = drafts.make()
    assert settings.get("dispatch:proposal:expired") is None
    assert settings.get("private-upload:still-needed") is not None
    request = proposals.review(card, "revise", instruction="按日期汇总")
    response = drafts.client.post(proposals.REVIEW, json=request)
    assert response.status_code == 200
    updated = response.json()
    assert updated["state"] == "pending" and updated["version"] > card["version"]
    assert drafts.client.post(proposals.URL, json=proposals.confirmation(card)).status_code == 409
    stopped = drafts.client.post(proposals.REVIEW, json=proposals.review(updated, "stop"))
    assert stopped.status_code == 200 and stopped.json()["state"] == "stopped"
    assert not drafts.calls
