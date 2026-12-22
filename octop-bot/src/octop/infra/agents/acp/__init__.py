"""Host-side ACP wiring for managed experts.

Protocol conversion and session attach live in octop-harness. This package
decides which MCP servers a managed turn adds, and keeps the chat cards aligned
with native file edits.
"""

from octop.infra.agents.acp.file_edits import install_acp_file_edits
from octop.infra.agents.acp.permissions import cancel_acp_thread, install_acp_permission_queue
from octop.infra.agents.acp.runtime_options import (
    acp_turn_options_scope,
    apply_acp_session_options,
    install_acp_runtime_options,
)
from octop.infra.agents.acp.tool_names import install_acp_tool_titles
from octop.infra.agents.acp.tool_payloads import install_acp_tool_payloads
from octop.infra.agents.acp.turn import attach_managed_turn

__all__ = [
    "acp_turn_options_scope",
    "apply_acp_session_options",
    "attach_managed_turn",
    "cancel_acp_thread",
    "install_acp_file_edits",
    "install_acp_permission_queue",
    "install_acp_runtime_options",
    "install_acp_tool_payloads",
    "install_acp_tool_titles",
]
