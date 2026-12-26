import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

import main


class PanelTests(unittest.IsolatedAsyncioTestCase):
    def test_no_model_tool_or_page_driver(self):
        ctx = Mock()
        main.setup(ctx)
        ctx.tool.assert_not_called()
        self.assertEqual(ctx.ego_panel.protocol, 1)
        self.assertFalse(hasattr(main, "ego_dispatch"))
        code = Path(main.__file__).with_name("panel.js").read_text()
        for api in (
            "createTaskSpace(",
            ".goto(",
            ".snapshot(",
            ".click(",
            ".fill(",
            ".keyboard",
            ".cdp(",
            ".finish(",
            "claimTaskSpace(",
        ):
            self.assertNotIn(api, code)

    async def test_no_arbitrary_actions(self):
        with patch.object(main.asyncio, "create_subprocess_exec") as cli:
            for op in ("page.click", "skill", "open", "input", "nodejs", "eval"):
                with self.assertRaises(ValueError):
                    await main.Panel()._read(
                        op, {"Oteam-" + "a" * 24: "https://example.com/"}, 1, ""
                    )
            cli.assert_not_called()

    async def test_no_control_without_exact_identity(self):
        with patch.object(main.asyncio, "create_subprocess_exec") as cli:
            for name, space in [
                ("other", 1),
                ("Oteam-" + "a" * 24, None),
                ("Oteam-" + "a" * 24, 0),
            ]:
                with self.assertRaises(ValueError):
                    await main.Panel().release(name, space)
            cli.assert_not_called()

    async def test_cli_absent_does_not_trigger_fallback(self):
        with patch.object(main.shutil, "which", return_value=None), self.assertRaises(RuntimeError):
            await main.Panel().observe({"Oteam-" + "a" * 24: "https://example.com/"})

    async def test_observation_does_not_start_the_browser(self):
        check = Mock(wait=AsyncMock(return_value=1))
        with (
            patch.object(main.sys, "platform", "darwin"),
            patch.object(main.shutil, "which", return_value="/unused"),
            patch.object(main.asyncio, "create_subprocess_exec", return_value=check) as cli,
        ):
            response = await main.Panel().observe({"Oteam-" + "f" * 24: "https://example.com/"})
            self.assertEqual(response, {})
            self.assertEqual(cli.await_count, 1)
            self.assertEqual(cli.call_args.args[0], "/usr/bin/pgrep")
