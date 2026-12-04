"""Guard uvicorn access-log redaction of URL query credentials."""

from __future__ import annotations

import inspect
import logging

from octop import launch
from octop.infra.utils.log_redact import QuerySecretFilter, redact_query_secrets


def test_request_log_hides_query_credentials() -> None:
    assert (
        redact_query_secrets("/api/agents/A1/chat/ws?token=eyJ.abc.def&lang=zh")
        == "/api/agents/A1/chat/ws?token=REDACTED&lang=zh"
    )
    assert redact_query_secrets("/dl?x=1&ticket=t1&Access_Token=a") == (
        "/dl?x=1&ticket=REDACTED&Access_Token=REDACTED"
    )
    assert redact_query_secrets("/api/health?tokens=1") == "/api/health?tokens=1"

    record = logging.LogRecord(
        "uvicorn.error",
        logging.INFO,
        "",
        0,
        '%s - "WebSocket %s" [accepted]',
        ("1.2.3.4:0", "/ws?token=secret"),
        None,
    )
    assert QuerySecretFilter().filter(record)
    assert "secret" not in record.getMessage()
    assert "token=REDACTED" in record.getMessage()


def test_filter_is_installed_after_uvicorn_logging_config() -> None:
    source = inspect.getsource(launch.run_foreground)
    assert source.index("install_query_secret_filter()") > source.rindex("uvicorn.Config(")
