"""A verified ordinary child can inherit only an explicitly enabled page grant."""

import asyncio
import os
import shutil
import unittest
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

import main

NAME = "Oteam-" + "a" * 24
URL = "https://portal.example/app"
FIXTURE = Path(__file__).parent / "fixtures" / "child_offline.mjs"


class ChildTests(unittest.IsolatedAsyncioTestCase):
    @contextmanager
    def offline_panel(self, case, frame=None):
        spawn = asyncio.create_subprocess_exec
        node = shutil.which("node")

        async def offline(*args, **kwargs):
            self.assertEqual(args, ("offline-cli", "nodejs"))
            return await spawn(
                node,
                "--import",
                FIXTURE.resolve().as_uri(),
                "--input-type=module",
                env={**os.environ, "TAB_CASE": case, "TEST_FRAME": str(frame) if frame else ""},
                **kwargs,
            )

        with (
            patch.object(main.Panel, "running", AsyncMock(return_value=True)),
            patch.object(main.shutil, "which", return_value="offline-cli"),
            patch.object(main.asyncio, "create_subprocess_exec", offline),
        ):
            yield main.Panel()

    async def observe(
        self, case="match", approved="", *, legacy=False, resource="east", frame=None
    ):
        with self.offline_panel(case, frame) as panel:
            extra = {} if legacy else {"resources": {NAME: resource}}
            return await panel.observe(
                {NAME: URL}, 42, approved=approved, frame=bool(frame), **extra
            )

    async def test_group_poll_uses_one_cli_and_preserves_each_scope(self):
        with (
            self.offline_panel("primary-group") as panel,
            patch.object(panel, "_run", wraps=panel._run) as cli,
        ):
            observe = panel.group_observer()
            manual = "Oteam-" + "b" * 24
            missing = "Oteam-" + "c" * 24
            ready, error, taken, stale = await asyncio.gather(
                observe({NAME: URL}, 42, resources={NAME: "east"}),
                observe({missing: URL}, 44),
                observe({manual: URL}, 43),
                observe({NAME: URL}, 43),
                return_exceptions=True,
            )
            self.assertEqual(cli.await_count, 1)
            self.assertEqual(ready["space"], NAME)
            self.assertTrue(ready["transferable"])
            self.assertIsInstance(error, RuntimeError)
            self.assertEqual(taken, {"space": manual, "space_id": 43, "state": "manual"})
            self.assertEqual(stale, {})
            with self.assertRaises(ValueError):
                await observe({NAME: URL}, 42, frame=True)
            self.assertEqual(cli.await_count, 1)

    async def test_transfer_requires_exactly_one_verified_non_sensitive_entry(self):
        self.assertIs((await self.observe("primary-match"))["transferable"], True)
        self.assertIs((await self.observe("primary-missing", resource=""))["transferable"], True)
        self.assertNotIn("transferable", await self.observe("primary-match", legacy=True))
        for case in (
            "missing",
            "wrong",
            "ambiguous",
            "moved",
            "password",
            "otp",
            "frame",
            "background",
        ):
            with self.subTest(case=case):
                self.assertFalse((await self.observe("primary-" + case)).get("transferable"))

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
