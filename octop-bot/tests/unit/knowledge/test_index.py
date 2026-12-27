"""Unit tests for per-knowledge-base sidecar indexes."""

from __future__ import annotations

from octop.infra.knowledge.index import KnowledgeIndex


def test_index_replaces_document_chunks_and_returns_cosine_top_k(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    index = KnowledgeIndex("kb-1")

    index.replace_doc_chunks(
        "doc-1",
        ["first", "second"],
        [[1.0, 0.0], [0.0, 1.0]],
        metadata=[{"page": 1}, {"page": 2}],
    )
    index.replace_doc_chunks("doc-2", ["third"], [[0.8, 0.2]])

    hits = index.search([1.0, 0.0], k=2)

    assert [hit.text for hit in hits] == ["first", "third"]
    assert hits[0].doc_id == "doc-1"
    assert hits[0].ordinal == 0
    assert hits[0].metadata == {"page": 1}

    index.replace_doc_chunks("doc-1", ["replacement"], [[0.0, 1.0]])
    assert [hit.text for hit in index.search([1.0, 0.0], k=5)] == ["third", "replacement"]

    index.delete_doc("doc-2")
    assert [hit.doc_id for hit in index.search([1.0, 0.0], k=5)] == ["doc-1"]
    assert index.list_doc_chunks("doc-1") == [(0, "replacement")]


def test_index_search_ranks_only_requested_documents(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    index = KnowledgeIndex("kb-1")
    index.replace_doc_chunks("stale", ["stale best", "stale next"], [[1.0, 0.0], [0.95, 0.05]])
    index.replace_doc_chunks("ready", ["ready match"], [[0.6, 0.4]])

    hits = index.search([1.0, 0.0], k=1, doc_ids={"ready"})

    assert [hit.text for hit in hits] == ["ready match"]
    assert index.search([1.0, 0.0], k=1, doc_ids=set()) == []


def test_search_keeps_only_top_k_hits_and_preserves_tie_order(tmp_path, monkeypatch):
    from unittest.mock import patch

    from octop.infra.knowledge import index as module

    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    index = KnowledgeIndex("kb-top-k")
    index.replace_doc_chunks(
        "z",
        ["negative", "early", "zero", "wrong dim"],
        [[-1, 0], [1, 1], [0, 0], [1]],
        metadata=[{"page": i} for i in range(4)],
    )
    index.replace_doc_chunks("a", ["late", "best"], [[1, 1], [1, 0]])
    index.replace_doc_chunks("hidden", ["excluded"] * 80, [[1, 0]] * 80)
    with patch.object(module, "Hit", wraps=module.Hit) as make_hit:
        hits = index.search([1, 0], k=2, doc_ids=["a", "z", "z"])
        assert [(hit.text, hit.metadata) for hit in hits] == [("best", {}), ("early", {"page": 1})]
        assert make_hit.call_count == 2
    assert [hit.text for hit in index.search([1, 0], 100, doc_ids=["z", "a"])] == [
        "best",
        "early",
        "late",
        "zero",
        "negative",
    ]


def test_streamed_search_uses_one_snapshot_across_doc_replacement(tmp_path, monkeypatch):
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    index = KnowledgeIndex("kb-snapshot")
    writer = KnowledgeIndex("kb-snapshot")
    index.replace_doc_chunks("a", ["first"] * 10, [[0, 1]] * 10)
    index.replace_doc_chunks("b", ["old"], [[1, 0]], metadata=[{"version": 1}])
    connect = index._connect
    rows_seen = 0

    def replace_on_third_row(cursor, row):
        nonlocal rows_seen
        rows_seen += 1
        if rows_seen == 3:
            writer.replace_doc_chunks("b", ["new"], [[1, 0]], metadata=[{"version": 2}])
        return row

    def read_during_write():
        conn = connect()
        conn.row_factory = replace_on_third_row
        return conn

    monkeypatch.setattr(index, "_connect", read_during_write)
    first = index.search([1, 0], 1)
    assert (first[0].text, first[0].metadata) == ("old", {"version": 1})
    latest = index.search([1, 0], 1)
    assert (latest[0].text, latest[0].metadata) == ("new", {"version": 2})


def test_search_preserves_nonfinite_sort_and_invalid_metadata_errors(tmp_path, monkeypatch):
    import json
    import math
    import sqlite3

    import pytest

    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    index = KnowledgeIndex("kb-legacy")
    index.replace_doc_chunks("a", ["low", "nan", "high"], [[-1], [math.nan], [1]])
    expected = sorted(
        [("low", -1), ("nan", math.nan), ("high", 1)], key=lambda pair: pair[1], reverse=True
    )
    assert [hit.text for hit in index.search([1], 2)] == [text for text, _ in expected[:2]]
    index.replace_doc_chunks("a", ["high", "low"], [[1], [-1]])
    with sqlite3.connect(index.path) as conn:
        conn.execute("UPDATE chunks SET meta_json='{' WHERE text='low'")
    with pytest.raises(json.JSONDecodeError):
        index.search([1], 1)
