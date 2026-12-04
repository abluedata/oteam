"""Keep credentials passed in URL query strings out of uvicorn's request log lines."""

from __future__ import annotations

import logging
import re

# Browsers cannot set headers on WebSocket or <img>/download URLs, so clients put session
# tokens, tickets and OAuth codes in the query string; uvicorn logs the full path.
_SECRET_QUERY = re.compile(
    r"([?&](?:token|access_token|refresh_token|ticket|code|sig|signature|key|api_key|"
    r"password|secret)=)[^&\s\"']*",
    re.IGNORECASE,
)
REDACTED = "REDACTED"
UVICORN_LOGGERS = ("uvicorn.access", "uvicorn.error")


def redact_query_secrets(text: str) -> str:
    return _SECRET_QUERY.sub(rf"\g<1>{REDACTED}", text)


class QuerySecretFilter(logging.Filter):
    """Rewrites string arguments (the request path) of each record before it is formatted."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple) and record.args:
            record.args = tuple(
                redact_query_secrets(arg) if isinstance(arg, str) else arg for arg in record.args
            )
        elif isinstance(record.msg, str):
            record.msg = redact_query_secrets(record.msg)
        return True


def install_query_secret_filter() -> None:
    """Attach the filter once to the loggers uvicorn writes request lines to."""
    for name in UVICORN_LOGGERS:
        target = logging.getLogger(name)
        if not any(isinstance(f, QuerySecretFilter) for f in target.filters):
            target.addFilter(QuerySecretFilter())


__all__ = ["REDACTED", "QuerySecretFilter", "install_query_secret_filter", "redact_query_secrets"]
