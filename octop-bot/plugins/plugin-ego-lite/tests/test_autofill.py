"""Run the actual plugin script with a local Node/jsdom TaskSpace substitute."""

import asyncio
import os
import shutil
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import main

NAME = "Oteam-" + "a" * 24
URL = "https://portal.example/login"
FIXTURE = Path(__file__).parent / "fixtures" / "panel_offline.mjs"


@unittest.skipUnless(os.name == "posix", "requires a private Unix socket")
class AutofillTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.panel = main.Panel()
        self.scenario = "observe"
        self.authorize = AsyncMock()
        spawn = asyncio.create_subprocess_exec
        node = shutil.which("node")
        self.assertIsNotNone(node)

        async def fake_spawn(*args, **kwargs):
            if args[0] == "/usr/bin/pgrep":
                return AsyncMock(wait=AsyncMock(return_value=0))
            self.assertEqual(args, ("offline-cli", "nodejs"))
            proc = await spawn(
                node,
                "--import",
                str(FIXTURE.resolve()),
                "--input-type=module",
                env={**os.environ, "FORM_CASE": self.scenario},
                **kwargs,
            )
            send = proc.communicate

            async def communicate(script):
                self.assertNotIn(b"fixture-password", script)
                self.assertNotIn(b"fixture-user", script)
                out, err = await send(script)
                self.assertEqual(proc.returncode, 0)
                self.assertNotIn(b"fixture-password", out)
                return out, err

            proc.communicate = communicate
            return proc

        self.enterContext(patch.object(main.shutil, "which", return_value="offline-cli"))
        self.enterContext(patch.object(main.asyncio, "create_subprocess_exec", fake_spawn))

    async def fill(self, **kwargs):
        await self.panel.fill_credentials(
            NAME,
            42,
            expected_url=URL,
            expected_resource="east",
            username="fixture-user",
            password="fixture-password",
            submit=kwargs.get("submit", False),
            authorize=self.authorize,
        )

    async def test_sensitive_page_stays_hidden_and_only_explicit_fill_uses_credentials(self):
        result = await self.panel.observe({NAME: URL}, 42, frame=True)
        self.assertEqual(result["state"], "paused")
        self.assertTrue(result["can_fill"])
        self.assertNotIn("image", result)
        self.authorize.assert_not_awaited()
        self.scenario = "fill"
        await self.fill()
        self.authorize.assert_awaited_once()

    async def test_reject_mismatched_or_unsafe_forms_before_release(self):
        for case in (
            "resource",
            "missing",
            "action",
            "hidden",
            "otp",
            "duplicate",
            "manual",
            "popup",
            "url",
        ):
            with self.subTest(case=case):
                self.scenario = case
                with self.assertRaises(RuntimeError):
                    await self.fill()
        self.authorize.assert_not_awaited()

    async def test_recheck_before_write_and_reject_submit(self):
        with self.assertRaises(ValueError):
            await self.fill(submit=True)
        for case in ("existing", "navigate"):
            self.scenario = case
            with self.assertRaises(RuntimeError):
                await self.fill()
        self.authorize.side_effect = PermissionError()
        with self.assertRaises(RuntimeError):
            await self.fill()
