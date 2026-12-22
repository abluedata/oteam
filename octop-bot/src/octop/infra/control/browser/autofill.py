"""Opt-in, resource-scoped credentials; never exposed as an agent tool.

The optional plugin owns atomic destination validation and password-field filling.
No JavaScript, CDP, command-line or generic tool fallback is permitted here.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

from cryptography.fernet import InvalidToken

from octop.infra.control.browser.bindings import Binding, Bindings, Rejected
from octop.infra.crypto.fernet import decrypt_json, encrypt_json
from octop.infra.db.repos.secrets import SecretRepo

PURPOSE = "ego_autofill_fernet"


@dataclass(repr=False)
class Credential:
    username: str = field(repr=False)
    password: str = field(repr=False)


class CredentialStore:
    """One encrypted record per owner/agent/catalog page, disabled on creation.

    Provision through the authenticated owner panel, never through a model tool.
    A page URL/resource/version change invalidates the stored opt-in.
    """

    def __init__(self, secrets: SecretRepo) -> None:
        self.secrets = secrets

    @staticmethod
    def key(uid: int, aid: str, pid: str) -> str:
        return "ego_autofill:" + json.dumps([uid, aid, pid], separators=(",", ":"))

    @staticmethod
    def eligible(page: dict[str, Any]) -> bool:
        return bool(
            page.get("access") == "control"
            and page.get("resource", "").strip()
            and urlsplit(page["url"]).scheme == "https"
        )

    def configure(
        self,
        uid: int,
        aid: str,
        page: dict[str, Any],
        credential: Credential,
        *,
        enabled: bool = False,
    ) -> None:
        if (
            type(enabled) is not bool
            or not credential.password
            or len(credential.password) > 4096
            or len(credential.username) > 1024
            or not self.eligible(page)
        ):
            raise Rejected(400, "autofill_configuration")
        self.secrets.put(
            self.key(uid, aid, page["page_id"]),
            encrypt_json(
                self.secrets,
                PURPOSE,
                {
                    "scope": self.key(uid, aid, page["page_id"]),
                    "enabled": enabled,
                    "url": page["url"],
                    "resource": page["resource"],
                    "version": page["version"],
                    "username": credential.username,
                    "password": credential.password,
                },
            ),
        )

    def delete(self, uid: int, aid: str, pid: str) -> None:
        self.secrets.delete(self.key(uid, aid, pid))

    def _record(self, uid: int, aid: str, page: dict[str, Any]) -> tuple[Credential, bool]:
        key = self.key(uid, aid, page["page_id"])
        blob = self.secrets.get(key)
        if blob is None or not self.eligible(page):
            raise Rejected(403, "autofill_disabled")
        # Strict decryption: unlike legacy compatibility helpers, no plaintext fallback.
        try:
            data = decrypt_json(self.secrets, PURPOSE, blob)
        except (InvalidToken, ValueError):
            raise Rejected(403, "autofill_disabled") from None
        if data.get("scope") != key or any(
            data.get(k) != page[k] for k in ("url", "resource", "version")
        ):
            raise Rejected(403, "autofill_disabled")
        username, password = data.get("username"), data.get("password")
        if not isinstance(username, str) or not isinstance(password, str) or not password:
            raise Rejected(403, "autofill_disabled")
        return Credential(username, password), data.get("enabled") is True

    def status(self, uid: int, aid: str, page: dict[str, Any]) -> dict[str, bool]:
        try:
            _, enabled = self._record(uid, aid, page)
        except Rejected:
            return {"configured": False, "enabled": False}
        return {"configured": True, "enabled": enabled}

    def set_enabled(self, uid: int, aid: str, page: dict[str, Any], enabled: bool) -> None:
        credential, _ = self._record(uid, aid, page)
        self.configure(uid, aid, page, credential, enabled=enabled)

    def load(self, uid: int, aid: str, page: dict[str, Any]) -> Credential:
        credential, enabled = self._record(uid, aid, page)
        if not enabled:
            raise Rejected(403, "autofill_disabled")
        return credential


async def fill(hub: Bindings, s: Binding, epoch: int, store: CredentialStore) -> None:
    """Explicit authenticated fill request; success returns no plugin output.

    ``secure_fill_protocol=1`` promises that the plugin atomically checks the exact
    top-level URL (including port/path/fragment), TaskSpace, and password input;
    refuses cross-origin frames, navigation races and form-action mismatches;
    never submits, logs, records, screenshots or returns credential values.
    Plugins without that contract fail closed, even if they have a fill method.
    """
    async with s.lock:
        credential = None
        try:
            hub.check(s, write=True)
            if epoch != s.control_epoch:
                raise Rejected()
            if not await hub.refresh(s) or not s.can_fill:
                raise Rejected()
            hub.check(s, write=True)
            if epoch != s.control_epoch or not store.eligible(s.page):
                raise Rejected()
            if getattr(s.engine, "secure_fill_protocol", None) != 1 or not callable(
                getattr(s.engine, "fill_credentials", None)
            ):
                raise Rejected(409, "autofill_unavailable")
            uid, aid, _ = s.scope
            credential = await asyncio.get_running_loop().run_in_executor(
                None, store.load, uid, aid, dict(s.page)
            )
            # Permission/epoch may change while credentials are being loaded.
            hub.check(s, write=True)
            if epoch != s.control_epoch:
                raise Rejected()

            async def authorize() -> None:
                # Recheck opt-in and ownership after the plugin has located the form.
                current = await asyncio.get_running_loop().run_in_executor(
                    None, store.load, uid, aid, dict(s.page)
                )
                hub.check(s, write=True)
                if current != credential or epoch != s.control_epoch:
                    raise Rejected()

            try:
                await s.engine.fill_credentials(
                    s.space,
                    s.space_id,
                    expected_url=s.page["url"],
                    expected_resource=s.page["resource"],
                    username=credential.username,
                    password=credential.password,
                    submit=False,
                    authorize=authorize,
                )
            except Exception:  # noqa: BLE001
                raise Rejected(409, "autofill_unavailable") from None
            hub.check(s, write=True)
            s.control_epoch += 1  # A completed request cannot be replayed.
            s.can_fill = False
            hub.audit(s, "autofill", "ok")
        except Rejected:
            raise
        except Exception:  # noqa: BLE001
            # Plugin/storage exceptions can contain passwords. Drop the chain too.
            raise Rejected(409, "autofill_unavailable") from None
        finally:
            # Python strings cannot be reliably zeroized; do not retain our reference.
            credential = None
