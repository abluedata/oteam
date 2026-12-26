from importlib import import_module

from click.testing import CliRunner

from octop.cli.main import cli


def test_freefall_preview_passes_text_and_prints_result():
    from unittest.mock import patch

    # The lazy-import test removes command modules from sys.modules. Resolve
    # the current module just as the CLI does instead of using a stale package attribute.
    m = import_module("octop.cli.commands.freefall")

    async def preview(text, port):
        assert text == "整理测试待办"
        assert port == 18765
        return "dry run finished"

    with patch.object(m, "preview", preview):
        result = CliRunner().invoke(cli, ["freefall-preview", "--port", "18765", "整理测试待办"])
    assert result.exit_code == 0, result.output
    assert "dry run finished" in result.output
    assert "no actions executed" in result.output


def test_freefall_preview_rejects_blank_text():
    result = CliRunner().invoke(cli, ["freefall-preview", "  "])
    assert result.exit_code == 2


def test_freefall_preview_refuses_non_demo_before_sending_text():
    import asyncio
    import json

    from websockets.asyncio.server import serve

    from octop.cli.commands.freefall import preview

    async def run():
        received = []

        async def fake_peer(ws):
            async for message in ws:
                received.append(message)
                await ws.send(
                    json.dumps(
                        {
                            "type": "session.created",
                            "data": {
                                "provider": "openai:remote",
                                "decider": "local",
                                "session": "demo",
                            },
                        }
                    )
                )

        async with serve(fake_peer, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            try:
                await preview("sample", port)
            except ValueError:
                pass
            else:
                raise AssertionError("A non-Demo peer was accepted")
        assert [json.loads(frame)["type"] for frame in received] == ["session.create"]

    asyncio.run(run())
