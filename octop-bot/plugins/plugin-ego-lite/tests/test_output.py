"""Check both CLI output streams with a real process and no running browser."""

import asyncio
import sys
import unittest
from unittest.mock import AsyncMock, patch

import main

READY = 'EGO_PANEL {"state":"ready"}\n'
NAME = "Oteam-" + "a" * 24


class OutputTests(unittest.IsolatedAsyncioTestCase):
    async def observe(self, stdout, stderr, status=0):
        spawn = asyncio.create_subprocess_exec

        async def cli(*args, **kwargs):
            if args[0] == "/usr/bin/pgrep":
                return AsyncMock(wait=AsyncMock(return_value=0))
            self.assertEqual(args, ("offline-cli", "nodejs"))
            code = (
                "import sys; sys.stdin.read(); "
                f"sys.stdout.write({stdout!r}); sys.stderr.write({stderr!r}); sys.exit({status})"
            )
            return await spawn(sys.executable, "-c", code, **kwargs)

        with (
            patch.object(main.shutil, "which", return_value="offline-cli"),
            patch.object(main.asyncio, "create_subprocess_exec", cli),
        ):
            return await main.Panel().observe({NAME: "https://example.invalid/"})

    async def test_stdout_and_stderr(self):
        for out, err in [("notice\n" + READY, "diagnostic"), ("", READY + "[space]\n")]:
            with self.subTest(out=out):
                self.assertEqual(await self.observe(out, err), {"state": "ready"})

    async def test_ambiguous_invalid_or_failed_commands_hide_diagnostics(self):
        for out, err, status in [
            (READY, 'EGO_PANEL {"state":"manual"}\n', 0),
            ("", "debug " + READY, 0),
            ("", "EGO_PANEL incomplete", 0),
            ("", "EGO_PANEL []", 0),
            ("", READY, 1),
        ]:
            with (
                self.subTest(out=out, err=err),
                self.assertRaisesRegex(RuntimeError, "^panel_unavailable$"),
            ):
                await self.observe(out, "private diagnostic\n" + err, status)
