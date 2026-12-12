"""Use the run transaction for synchronous permission readers on the dispatch thread."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from threading import local
from typing import Any

from octop.infra.db.pool import DatabasePool


class RunPool:
    """Non-owning adapter. A run lock and its permission checks must fit in one pool slot.

    No connection crosses an await. Never share a connection between worker threads or
    request handlers. Only the outer transaction commits, including on rollback.
    """

    def __init__(self, pool: DatabasePool):
        self._pool = pool
        self.dialect = pool.dialect
        self._active = local()

    @contextmanager
    def connect(self) -> Iterator[Any]:
        existing = getattr(self._active, "conn", None)
        if existing is not None:
            yield existing
            return
        with self._pool.connect() as conn:
            yield conn

    @contextmanager
    def transaction(self) -> Iterator[Any]:
        existing = getattr(self._active, "conn", None)
        if existing is not None:
            yield existing
            return
        with self._pool.transaction() as conn:
            self._active.conn = conn
            try:
                yield conn
            finally:
                del self._active.conn

    def close(self) -> None:
        # The server owns the underlying pool.
        pass
