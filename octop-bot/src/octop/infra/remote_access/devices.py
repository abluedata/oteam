"""A phone proves possession of its registered key on every new transport."""

from __future__ import annotations

import base64
import hashlib
import os
import secrets
from typing import Any
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import now_ts
from octop.infra.db.repos.remote_devices import DeviceRow, RemoteDeviceRepo
from octop.infra.errors import ErrorCode, OctopError

# A desktop process owns one control plane. The old local test switch remains independent.
_cloud_origin: str | None = None


def set_cloud_origin(value: str | None) -> None:
    global _cloud_origin
    _cloud_origin = value


def enabled() -> bool:
    return _cloud_origin is not None or os.environ.get("OCTOP_REMOTE_ACCESS") == "1"


def phone_origin() -> str | None:
    raw = _cloud_origin or os.environ.get("OCTOP_REMOTE_ORIGIN", "")
    try:
        url = urlsplit(raw)
        if url.hostname and not any(c.isspace() or c == "\\" for c in raw):
            host = f"[{url.hostname}]" if ":" in url.hostname else url.hostname
            port = f":{url.port}" if url.port else ""
            if raw == f"https://{host}{port}":
                return raw
    except ValueError:
        pass
    return None


def denied(code: str = "forbidden") -> OctopError:
    return OctopError(ErrorCode.FORBIDDEN, code, details={"reason": code})


def _digest(code: str) -> str:
    return hashlib.sha256(code.strip().upper().encode()).hexdigest()


def _valid_proof(public_key: str, challenge: str, signature: str) -> bool:
    """Web Crypto ECDSA signature is fixed-width r||s. Cryptography accepts DER."""
    try:
        key = serialization.load_der_public_key(base64.b64decode(public_key, validate=True))
        sig = base64.b64decode(signature, validate=True)
        if (
            not isinstance(key, ec.EllipticCurvePublicKey)
            or not isinstance(key.curve, ec.SECP256R1)
            or len(sig) != 64
        ):
            return False
        key.verify(
            encode_dss_signature(int.from_bytes(sig[:32], "big"), int.from_bytes(sig[32:], "big")),
            challenge.encode("ascii"),
            ec.ECDSA(hashes.SHA256()),
        )
    except (ValueError, InvalidSignature, UnsupportedAlgorithm):
        return False
    return True


ACCOUNT = {"target_type": "account", "target_id": "self"}


class DeviceAccess:
    def __init__(self, pool: DatabasePool):
        self.repo = RemoteDeviceRepo(pool)

    def account_access(self, device_id: str, user_id: int) -> bool:
        return self.authorized(device_id, user_id, "account", "self")

    def authorized(self, device_id: str, user_id: int, target_type: str, target_id: str) -> bool:
        """Run admission checks the current grant in addition to its own resource policy."""
        if not enabled():
            return False
        row = self.repo.get(device_id, now_ts())
        return (
            row is not None
            and row.status == "approved"
            and row.user_id == user_id
            and (
                row.targets == [ACCOUNT]
                or {"target_type": target_type, "target_id": target_id} in row.targets
            )
        )

    def invite(self, user_id: int, targets: list[dict[str, str]]) -> dict[str, Any]:
        if not enabled():
            raise denied("disabled")
        code = "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(12))
        now = now_ts()
        device_id = secrets.token_urlsafe(24)
        pairing_id = secrets.token_urlsafe(24)
        expires = now + 300
        if not self.repo.invite(
            user_id, device_id, pairing_id, targets, _digest(code), expires, now
        ):
            raise denied()
        return {
            "pairing_id": pairing_id,
            "device_id": device_id,
            "code": code,
            "expires_at": expires,
            "phone_origin": phone_origin(),
        }

    def list_devices(self, user_id: int) -> list[dict[str, Any]]:
        return [
            {
                "device_id": row.id,
                "name": row.name,
                "targets": row.targets,
                "status": row.status,
                "verification_code": row.verification_code,
                "last_seen_at": row.last_seen_at,
            }
            for row in self.repo.owned(user_id, now_ts())
        ]

    def cancel(self, user_id: int, pairing_id: str) -> None:
        if not self.repo.cancel(user_id, pairing_id):
            raise denied()

    def claim(
        self, code: str, name: str, public_key: str, challenge: str, signature: str
    ) -> dict[str, Any]:
        if not enabled() or not _valid_proof(public_key, challenge, signature):
            raise denied("invalid_pairing")
        verification_code = f"{secrets.randbelow(1_000_000):06d}"
        row = self.repo.claim(_digest(code), name, public_key, verification_code, now_ts())
        if not row:
            raise denied("invalid_pairing")
        return {"type": "claimed", "device_id": row.id, "verification_code": row.verification_code}

    def pending_scope(self, user_id: int, device_id: str) -> list[dict[str, str]]:
        row = self.repo.get(device_id, now_ts())
        if row is None or row.user_id != user_id or row.status != "pending":
            raise denied()
        return row.targets

    def approve(self, user_id: int, device_id: str, verification_code: str) -> None:
        if not enabled() or not self.repo.approve(user_id, device_id, verification_code, now_ts()):
            raise denied()

    def revoke(self, user_id: int, device_id: str) -> None:
        if not self.repo.revoke(user_id, device_id):
            raise denied()

    def register_self(
        self,
        user_id: int,
        name: str,
        public_key: str,
        targets: list[dict[str, str]],
    ) -> dict[str, Any]:
        """Bind a device key directly for an already JWT-authenticated user."""
        try:
            key = serialization.load_der_public_key(base64.b64decode(public_key, validate=True))
            if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(
                key.curve, ec.SECP256R1
            ):
                raise ValueError("unsupported_key")
        except (ValueError, UnsupportedAlgorithm) as exc:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid_public_key", status=400) from exc
        now = now_ts()
        row = self.repo.register_approved(
            user_id=user_id,
            device_id=secrets.token_urlsafe(24),
            pairing_id=secrets.token_urlsafe(24),
            name=name.strip()[:64] or "Mobile Device",
            public_key=public_key,
            targets=targets,
            now=now,
        )
        if row is None:
            raise denied()
        return {
            "device_id": row.id,
            "name": row.name,
            "status": "approved",
            "targets": row.targets,
        }

    def authenticate(self, device_id: str, challenge: str, signature: str) -> DeviceRow | None:
        row = self.repo.get(device_id, now_ts())
        if not enabled() or row is None or not _valid_proof(row.public_key, challenge, signature):
            raise denied("revoked")
        if row.status == "pending":
            return None
        session = self.repo.open_session(row, now_ts())
        if session is None:
            raise denied("revoked")
        return session

    def check(self, session: DeviceRow) -> None:
        now = now_ts()
        row = self.repo.get(session.id, now)
        if (
            not enabled()
            or row is None
            or row.status != "approved"
            or row.grant_version != session.grant_version
        ):
            raise denied("revoked")
        if row.session_version != session.session_version:
            raise OctopError(
                ErrorCode.FORBIDDEN, "superseded", status=409, details={"reason": "superseded"}
            )
        if (row.last_seen_at or 0) < now - 60:
            self.repo.touch(row, now)
