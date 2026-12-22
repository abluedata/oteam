"""A private assignment is authorized by the host, never by message metadata alone."""

from types import SimpleNamespace

import pytest

from octop.infra.agents.assignment_turn import is_assignment_turn, prepare_assignment_request
from octop.infra.errors import OctopError
from octop.infra.workspaces.assignment_copy import ASSIGNMENT_KEY, bind_assignment


def test_ordinary_turn_is_not_redirected_and_stamp_alone_is_rejected():
    request = {"user": "9", "allowed_tools": ["execute"]}
    assert not prepare_assignment_request(request, "engineer", "job", in_room=False)
    assert request["allowed_tools"] == ["execute"]
    request["configurable"] = {ASSIGNMENT_KEY: "job"}
    with pytest.raises(OctopError):
        prepare_assignment_request(request, "engineer", "job", in_room=False)


def test_only_owner_expert_and_explicit_file_tools_in_the_assigned_thread(tmp_path):
    task = SimpleNamespace(owner=9, work=tmp_path)
    request = {
        "user": "9",
        "allowed_tools": ["execute", "read_file", "call_agent"],
        "skills": ["shell"],
        "mcp_servers": ["remote"],
        "configurable": {ASSIGNMENT_KEY: "job"},
    }
    with bind_assignment(task, "job", "engineer"):
        assert is_assignment_turn("engineer", "job")
        for agent, tid, room, override in [
            ("other", "job", False, {}),
            ("engineer", "other", False, {}),
            ("engineer", "job", True, {}),
            ("engineer", "job", False, {"user": "10"}),
            ("engineer", "job", False, {"configurable": {}}),
            ("engineer", "job", False, {"allowed_tools": ["execute"]}),
        ]:
            with pytest.raises(OctopError):
                prepare_assignment_request({**request, **override}, agent, tid, in_room=room)
        assert prepare_assignment_request(request, "engineer", "job", in_room=False)
        assert request["allowed_tools"] == ["read_file"]
        assert not request["skills"] and not request["mcp_servers"]
    assert not is_assignment_turn("engineer", "job")
