import asyncio
import importlib.util
import json
import unittest
from pathlib import Path
from unittest.mock import patch

# Test the legacy implementation without depending on build artifacts.
fixture = Path(__file__).parent / "tests/fixtures/legacy/0.1.0/main.py"
spec = importlib.util.spec_from_file_location("standalone", fixture)
main = importlib.util.module_from_spec(spec)
spec.loader.exec_module(main)


class PluginTests(unittest.IsolatedAsyncioTestCase):
    async def test_block_unconfigured_origins(self):
        with patch.dict("os.environ", {"EGO_LITE_ORIGINS": "https://example.com"}):
            for url in [
                "file:///tmp/a",
                "javascript:alert(1)",
                "https://example.com.evil",
                "https://a@example.com",
                "https://example.com:88",
                "http://example.com",
                "https://evil.com\\@example.com",
                "https://example.com:bad",
            ]:
                self.assertFalse(json.loads(await main.ego_open(url))["ok"], url)

    async def test_invalid_session_or_ref(self):
        for call in [
            main.ego_snapshot("other"),
            main.ego_click("a" * 32, "body"),
            main.ego_fill("a" * 32, "text=abc", "secret"),
        ]:
            self.assertFalse(json.loads(await call)["ok"])

    async def test_missing_cli(self):
        with patch.object(main, "_cli", return_value=None):
            self.assertFalse(json.loads(await main.ego_status())["ok"])

    async def test_timeout(self):
        with (
            patch.object(main, "_cli", return_value="fake"),
            patch.object(main.asyncio, "create_subprocess_exec") as spawn,
        ):
            proc = spawn.return_value
            proc.communicate.side_effect = asyncio.TimeoutError
            proc.returncode = None
            from unittest.mock import Mock

            proc.kill = Mock()
            result = json.loads(await main.ego_status())
            self.assertFalse(result["ok"])
            proc.kill.assert_called_once()
            proc.wait.assert_awaited_once()
