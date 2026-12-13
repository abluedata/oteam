"""Persistence for single-use invitations and their resulting scoped device grants."""

from __future__ import annotations

import json
from dataclasses import dataclass

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows

# Invalidate access when an account is disabled, reset, or changes MFA credentials.
_ACTIVE = """
EXISTS (SELECT 1 FROM users u WHERE u.id=remote_devices.user_id AND u.disabled=0
        AND u.password_version=remote_devices.password_version
        AND u.mfa_version=remote_devices.mfa_version)
"""


@dataclass(frozen=True)
class DeviceRow:
    id: str
    pk: int
    user_id: int
    name: str
    public_key: str
    verification_code: str
    status: str
    grant_version: int
    session_version: int
    last_seen_at: int | None
    targets: list[dict[str, str]]

    @classmethod
    def from_row(cls, row: DbRow) -> DeviceRow:
        return cls(
            id=row["device_id"],
            pk=row["id"],
            user_id=row["user_id"],
            name=row["name"],
            public_key=row["public_key"],
            verification_code=row["verification_code"],
            status=row["status"],
            grant_version=row["grant_version"],
            session_version=row["session_version"],
            last_seen_at=row["last_seen_at"],
            targets=json.loads(row["targets_json"]),
        )


class RemoteDeviceRepo:
    def __init__(self, db: DatabasePool) -> None:
        self.db = db

    def invite(
        self,
        user_id: int,
        device_id: str,
        pairing_id: str,
        targets: list[dict[str, str]],
        digest: str,
        expires: int,
        now: int,
    ) -> bool:
        with self.db.transaction() as conn:
            conn.execute(
                "DELETE FROM remote_devices WHERE user_id=? AND status IN ('invited','pending') AND expires_at<=?",
                (user_id, now),
            )
            created = conn.execute(
                """INSERT INTO remote_devices
                   (user_id,password_version,mfa_version,device_id,pairing_id,targets_json,code_digest,expires_at,status)
                   SELECT id,password_version,mfa_version,?,?,?,?,?,'invited'
                   FROM users WHERE id=? AND disabled=0""",
                (device_id, pairing_id, json.dumps(targets), digest, expires, user_id),
            )
            return bool(created.rowcount)

    def cancel(self, user_id: int, pairing_id: str) -> bool:
        with self.db.transaction() as conn:
            return bool(
                conn.execute(
                    "DELETE FROM remote_devices WHERE user_id=? AND pairing_id=? AND status IN ('invited','pending')",
                    (user_id, pairing_id),
                ).rowcount
            )

    def claim(
        self, digest: str, name: str, public_key: str, verification_code: str, now: int
    ) -> DeviceRow | None:
        with self.db.transaction() as conn:
            row = conn.execute(
                f"""UPDATE remote_devices SET code_digest=NULL, name=?, public_key=?,
                    verification_code=?,status='pending'
                    WHERE code_digest=? AND status='invited' AND expires_at>? AND {_ACTIVE}
                    RETURNING *""",
                (name, public_key, verification_code, digest, now),
            ).fetchone()
        return DeviceRow.from_row(row) if row else None

    def get(self, device_id: str, now: int) -> DeviceRow | None:
        with self.db.connect() as conn:
            row = conn.execute(
                f"""SELECT * FROM remote_devices WHERE device_id=? AND {_ACTIVE}
                    AND (status='approved' OR (status='pending' AND expires_at>?))""",
                (device_id, now),
            ).fetchone()
        return DeviceRow.from_row(row) if row else None

    def owned(self, user_id: int, now: int) -> list[DeviceRow]:
        with self.db.connect() as conn:
            rows = conn.execute(
                f"""SELECT * FROM remote_devices WHERE user_id=? AND {_ACTIVE}
                    AND (status IN ('approved','revoked') OR (status='pending' AND expires_at>?))
                    ORDER BY id DESC""",
                (user_id, now),
            ).fetchall()
        return map_rows(rows, DeviceRow)

    def approve(self, user_id: int, device_id: str, verification_code: str, now: int) -> bool:
        with self.db.transaction() as conn:
            return bool(
                conn.execute(
                    f"""UPDATE remote_devices SET status='approved', verification_code='',
                    grant_version=grant_version+1 WHERE device_id=? AND user_id=? AND {_ACTIVE}
                    AND verification_code=? AND status='pending' AND expires_at>?""",
                    (device_id, user_id, verification_code, now),
                ).rowcount
            )

    def revoke(self, user_id: int, device_id: str) -> bool:
        with self.db.transaction() as conn:
            return bool(
                conn.execute(
                    """UPDATE remote_devices SET status='revoked',public_key='',verification_code='',
                   grant_version=grant_version+1 WHERE user_id=? AND device_id=?
                   AND status IN ('approved','pending')""",
                    (user_id, device_id),
                ).rowcount
            )

    def open_session(self, device: DeviceRow, now: int) -> DeviceRow | None:
        with self.db.transaction() as conn:
            row = conn.execute(
                f"""UPDATE remote_devices SET session_version=session_version+1,last_seen_at=?
                   WHERE device_id=? AND status='approved' AND grant_version=? AND {_ACTIVE}
                   RETURNING *""",
                (now, device.id, device.grant_version),
            ).fetchone()
        return DeviceRow.from_row(row) if row else None

    def touch(self, device: DeviceRow, now: int) -> None:
        with self.db.transaction() as conn:
            conn.execute(
                """UPDATE remote_devices SET last_seen_at=? WHERE device_id=?
                   AND status='approved' AND session_version=? AND last_seen_at<?""",
                (now, device.id, device.session_version, now - 60),
            )

    def register_approved(
        self,
        user_id: int,
        device_id: str,
        pairing_id: str,
        name: str,
        public_key: str,
        targets: list[dict[str, str]],
        now: int,
    ) -> DeviceRow | None:
        with self.db.transaction() as conn:
            row = conn.execute(
                """INSERT INTO remote_devices
                   (user_id,password_version,mfa_version,device_id,pairing_id,name,public_key,
                    verification_code,targets_json,code_digest,expires_at,status,grant_version,last_seen_at)
                   SELECT id,password_version,mfa_version,?,?,?,?,'',?,NULL,0,'approved',1,?
                   FROM users WHERE id=? AND disabled=0
                   RETURNING *""",
                (device_id, pairing_id, name, public_key, json.dumps(targets), now, user_id),
            ).fetchone()
        return DeviceRow.from_row(row) if row else None
