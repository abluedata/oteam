"""Dashboard text turns from an explicitly paired personal phone."""

import time
from uuid import uuid4

from octop_gateway.models import ChannelSubject, InboundMessage, TextContent

from octop.infra.gateway.ws import WS_CHANNEL_ID
from octop.infra.organization.conversations import Conversations
from octop.infra.remote_access.contracts import Payload
from octop.infra.remote_access.devices import DeviceAccess, denied


class PhoneChat:
    def __init__(self, conversations: Conversations):
        self.history = conversations
        self.gateway = conversations.gateway
        self.receipts: dict[tuple[str, str], Payload] = {}

    def assistants(self, uid: int) -> list[Payload]:
        if not getattr(self.gateway, "channel_manager", None):
            return []
        with self.history.db.connect() as conn:
            rows = conn.execute(
                """SELECT a.agent_id,a.name FROM agents a
                JOIN users u ON u.id=a.user_id AND u.disabled=0
                WHERE a.user_id=? AND a.enabled=1 AND a.kind<>'team' ORDER BY a.name,a.agent_id""",
                (uid,),
            ).fetchall()
        return [
            {
                "target_type": "assistant",
                "target_id": row["agent_id"],
                "title": row["name"],
                "status": "ready",
                "capabilities": ["start"],
            }
            for row in rows
        ]

    def prepare(
        self, uid: int, did: str, typ: str, tid: str, rid: str, cmd: Payload
    ) -> InboundMessage:
        text = cmd.get("text", "").strip()
        if not text or not DeviceAccess(self.history.db).account_access(did, uid):
            raise denied()
        registry = self.gateway.thread_registry
        if typ == "assistant" and cmd["kind"] == "start" and not rid:
            if not any(a["target_id"] == tid for a in self.assistants(uid)):
                raise denied()
            agent = tid
            key = "dashboard:phone:" + uuid4().hex
            thread = registry.create_thread(
                agent_id=agent,
                user_id=uid,
                channel_type="dashboard",
                session_key=key,
                title=text[:60],
                last_active=int(time.time()),
            )
        elif typ == "thread" and cmd["kind"] == "reply":
            snap = self.history.snapshot(uid, typ, tid, rid)
            if snap["status"] != "completed":
                raise denied()
            row = registry.get_thread(tid)
            if not row or row.user_id != uid:
                raise denied()
            thread, agent, key = tid, row.agent_id, row.session_key
        else:
            raise denied()
        return InboundMessage(
            channel_id=WS_CHANNEL_ID,
            channel_type="dashboard",
            tenant_id=agent,
            channel_subject=ChannelSubject(subject_id=str(uid)),
            channel_session_id=key,
            content=[TextContent(text=text)],
            metadata={
                "thread_id": thread,
                "session_key": key,
                "ws_connection_id": "phone:" + did,
                "user_is_admin": False,
            },
        )
