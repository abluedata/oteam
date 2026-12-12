"""Run-scoped SQL. Every read of a mutable checkpoint takes the same transaction lock."""

from __future__ import annotations

from typing import Any

from octop.infra.db.repos._base import DbRow


class ControlRepo:
    def __init__(self, conn: Any, dialect: str):
        self.conn = conn
        self.lock = " FOR UPDATE" if dialect == "postgresql" else ""

    def find(self, computer_id: str, run_id: str) -> str | None:
        row = self.conn.execute(
            "SELECT state_json FROM control_runs WHERE computer_id=? AND run_id=?" + self.lock,
            (computer_id, run_id),
        ).fetchone()
        return str(row["state_json"]) if row else None

    def current(self, computer_id: str, target_type: str, target_id: str) -> str | None:
        row = self.conn.execute(
            "SELECT state_json FROM control_runs WHERE computer_id=? AND target_type=? "
            "AND target_id=? AND current_run=1" + self.lock,
            (computer_id, target_type, target_id),
        ).fetchone()
        return str(row["state_json"]) if row else None

    def archive(self, run_id: str) -> None:
        self.conn.execute("UPDATE control_runs SET current_run=0 WHERE run_id=?", (run_id,))

    def insert(
        self, computer_id: str, run_id: str, target_type: str, target_id: str, state: str
    ) -> bool:
        row = self.conn.execute(
            "INSERT INTO control_runs(computer_id,run_id,target_type,target_id,state_json) "
            "VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id",
            (computer_id, run_id, target_type, target_id, state),
        ).fetchone()
        return row is not None

    def update(self, run_id: str, state: str) -> None:
        self.conn.execute("UPDATE control_runs SET state_json=? WHERE run_id=?", (state, run_id))

    def receipt(self, computer_id: str, user_id: int, command_id: str) -> DbRow | None:
        row: DbRow | None = self.conn.execute(
            "SELECT run_id,device_id,digest,receipt_json FROM control_commands "
            "WHERE computer_id=? AND user_id=? AND command_id=?",
            (computer_id, user_id, command_id),
        ).fetchone()
        return row

    def receive(
        self,
        computer_id: str,
        user_id: int,
        command_id: str,
        device_id: str,
        run_id: str,
        digest: str,
        receipt: str,
    ) -> bool:
        row = self.conn.execute(
            "INSERT INTO control_commands(computer_id,user_id,command_id,device_id,run_id,digest,receipt_json) "
            "VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id",
            (computer_id, user_id, command_id, device_id, run_id, digest, receipt),
        ).fetchone()
        return row is not None

    def emit(self, run_id: str, epoch: int, seq: int, event: str) -> None:
        self.conn.execute(
            "INSERT INTO control_events(run_id,epoch,seq,event_json) VALUES(?,?,?,?)",
            (run_id, epoch, seq, event),
        )

    def events(self, run_id: str, epoch: int, after_seq: int, limit: int) -> list[str]:
        return [
            r["event_json"]
            for r in self.conn.execute(
                "SELECT event_json FROM control_events WHERE run_id=? AND epoch=? AND seq>? "
                "ORDER BY seq LIMIT ?",
                (run_id, epoch, after_seq, limit),
            ).fetchall()
        ]

    def append(self, run_id: str, message_id: str, speaker_id: str, delta: str) -> int:
        size = len(delta.encode("utf-8"))
        row = self.conn.execute(
            "INSERT INTO control_messages(run_id,message_id,speaker_id,content,byte_length) VALUES(?,?,?,?,?) "
            "ON CONFLICT(run_id,message_id,speaker_id) DO UPDATE SET "
            "content=control_messages.content || excluded.content, "
            "byte_length=control_messages.byte_length+excluded.byte_length RETURNING byte_length",
            (run_id, message_id, speaker_id, delta, size),
        ).fetchone()
        return int(row["byte_length"]) - size

    def messages(self, run_id: str) -> list[DbRow]:
        return list(
            self.conn.execute(
                "SELECT message_id,speaker_id,content FROM control_messages WHERE run_id=? ORDER BY id",
                (run_id,),
            ).fetchall()
        )
