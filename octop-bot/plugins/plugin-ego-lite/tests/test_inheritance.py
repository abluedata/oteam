"""A verified ordinary child can inherit only an explicitly enabled page grant."""

import asyncio
import os
import shutil
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

import main

NAME = "Oteam-" + "a" * 24
URL = "https://portal.example/app"
FIXTURE = Path(__file__).parent / "fixtures" / "child_offline.mjs"


class ChildTests(unittest.IsolatedAsyncioTestCase):
    async def observe(
        self, case="match", approved="", *, legacy=False, resource="east", frame=None
    ):
        spawn = asyncio.create_subprocess_exec
        node = shutil.which("node")

        async def offline(*args, **kwargs):
            if args[0] == "/usr/bin/pgrep":
                return AsyncMock(wait=AsyncMock(return_value=0))
            self.assertEqual(args, ("offline-cli", "nodejs"))
            return await spawn(
                node,
                "--import",
                str(FIXTURE.resolve()),
                "--input-type=module",
                env={**os.environ, "TAB_CASE": case, "TEST_FRAME": str(frame) if frame else ""},
                **kwargs,
            )

        with (
            patch.object(main.shutil, "which", return_value="offline-cli"),
            patch.object(main.asyncio, "create_subprocess_exec", offline),
        ):
            extra = {} if legacy else {"resources": {NAME: resource}}
            return await main.Panel().observe(
                {NAME: URL}, 42, approved=approved, frame=bool(frame), **extra
            )

    async def test_recheck_before_returning_an_inherited_frame(self):
        token = (await self.observe())["candidate"]
        with TemporaryDirectory() as folder:
            path = Path(folder) / "preview.png"
            result = await self.observe(approved=token, frame=path)
            self.assertEqual(result["state"], "ready")
            self.assertEqual(result["mime"], "image/png")
            self.assertTrue(result["image"])
            self.assertFalse(path.exists())
            for case, state in (
                ("changed-during-frame", "paused"),
                ("otp-during-frame", "paused"),
                ("handoff-during-frame", "manual"),
            ):
                with self.subTest(case=case):
                    result = await self.observe(case, approved=token, frame=path)
                    self.assertEqual(result["state"], state)
                    self.assertNotIn("image", result)
                    self.assertFalse(path.exists())

    async def test_exact_child_can_be_confirmed_once(self):
        first = await self.observe()
        self.assertEqual(first["state"], "popup")
        self.assertEqual(first["candidate_url"], URL)
        self.assertEqual(first["candidate_resource"], "east")
        self.assertIs(first["sensitive"], False)
        token = first["candidate"]
        self.assertEqual((await self.observe(approved=token))["state"], "ready")
        changed = await self.observe("wrong", approved=token)
        self.assertNotEqual(changed["state"], "ready")
        legacy = await self.observe(legacy=True)
        self.assertEqual(legacy["state"], "popup")
        self.assertNotIn("candidate_url", legacy)

    async def test_no_unverified_scope_or_sensitive_preview(self):
        for case in (
            "wrong",
            "missing",
            "ambiguous",
            "password",
            "otp",
            "frame",
            "manual",
            "cross",
            "other",
            "user",
            "moved",
        ):
            with self.subTest(case=case):
                result = await self.observe(case)
                self.assertNotIn("candidate_url", result)
                self.assertNotIn("candidate_resource", result)
                self.assertNotIn("private=data", str(result))
                self.assertNotIn("image", result)
                self.assertNotEqual(result["state"], "ready")
                if case in {"password", "otp", "cross", "moved", "user"}:
                    self.assertEqual(result["state"], "paused")
        no_resource = await self.observe(resource="")
        self.assertEqual(no_resource["candidate_resource"], "")
