"""Program checks on a Goal task's deliverables. No model: open the files and look.

``run_checks`` returns one result per check. Manual items and reviews stay pending
(``passed=None``); the administrator and the reviewer decide those.
"""

from __future__ import annotations

import csv
import io
import re
import zipfile
from collections.abc import Callable
from pathlib import PurePosixPath

from octop.infra.bot_groups.goal import CheckResult, Deliverable, GoalTask
from octop.infra.bot_tasks.deliverables import inspect_file

Reader = Callable[[str], bytes | None]


def _text(data: bytes) -> str | None:
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return None


def _same(a: str, b: str) -> bool:
    return re.sub(r"\s+", "", a).casefold() == re.sub(r"\s+", "", b).casefold()


def headings(kind: str, data: bytes) -> list[str] | None:
    """Section titles of a Markdown or Word file, or None when it cannot be read."""
    if kind == "md":
        text = _text(data)
        if text is None:
            return None
        return [
            m.group(1).strip()
            for m in re.finditer(r"^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$", text, re.MULTILINE)
        ]
    if kind == "docx":
        from docx import Document  # noqa: PLC0415
        from docx.opc.exceptions import PackageNotFoundError  # noqa: PLC0415

        try:
            document = Document(io.BytesIO(data))
        except (PackageNotFoundError, zipfile.BadZipFile, KeyError, ValueError):
            return None
        return [
            p.text.strip()
            for p in document.paragraphs
            if p.text.strip()
            and (
                (
                    p.style is not None
                    and (p.style.name or "").lower().startswith(("heading", "title"))
                )
                or (p.style is not None and (p.style.name or "").startswith("标题"))
            )
        ]
    return None


def header_row(kind: str, data: bytes) -> list[str] | None:
    """Column names of the first table, or None when there is no readable table."""
    if kind == "csv":
        text = _text(data)
        if text is None:
            return None
        for row in csv.reader(io.StringIO(text)):
            if any(cell.strip() for cell in row):
                return [cell.strip() for cell in row]
        return None
    if kind == "md":
        text = _text(data)
        if text is None:
            return None
        lines = text.splitlines()
        for index, line in enumerate(lines[:-1]):
            if "|" in line and re.fullmatch(
                r"\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*", lines[index + 1]
            ):
                return [cell.strip() for cell in line.strip().strip("|").split("|")]
        return None
    if kind == "xlsx":
        from openpyxl import load_workbook  # noqa: PLC0415

        try:
            sheet = load_workbook(io.BytesIO(data), read_only=True, data_only=True).worksheets[0]
        except (zipfile.BadZipFile, KeyError, ValueError, IndexError, OSError):
            return None
        for row in sheet.iter_rows(values_only=True):
            cells = [str(c).strip() for c in row if c is not None and str(c).strip()]
            if cells:
                return cells
        return None
    return None


def _check_file(
    check_kind: str, target: Deliverable, data: bytes | None, columns: list[str]
) -> str:
    """What is wrong (empty when the check passes)."""
    name = PurePosixPath(target.path).name
    if data is None:
        return f"{target.path} was not found in the group files"
    if not data.strip():
        return f"{target.path} is empty"
    if check_kind == "opens":
        inspection = inspect_file(name, data)
        return "; ".join(inspection.problems) and f"{target.path}: " + "; ".join(
            inspection.problems
        )
    if check_kind == "sections":
        found = headings(target.file_kind(), data)
        if found is None:
            return f"{target.path} could not be read for headings"
        missing = [s for s in target.sections or [] if not any(_same(s, h) for h in found)]
        return f"{target.path} is missing sections: {', '.join(missing)}" if missing else ""
    if check_kind == "table_columns":
        header = header_row(target.file_kind(), data)
        if header is None:
            return f"{target.path} has no table"
        missing = [c for c in columns if not any(_same(c, h) for h in header)]
        return f"{target.path} table is missing columns: {', '.join(missing)}" if missing else ""
    return ""


def run_checks(task: GoalTask, folder: str, read: Reader) -> list[CheckResult]:
    files = {d.id: d for d in task.deliverables}
    cache: dict[str, bytes | None] = {}
    results = []
    for check in task.checks:
        target = files.get(check.deliverable or "")
        if check.kind in {"manual", "review"} or target is None:
            results.append(CheckResult(check_id=check.id, passed=None))
            continue
        path = f"{folder}/{target.path}"
        if path not in cache:
            cache[path] = read(path)
        problem = _check_file(check.kind, target, cache[path], check.columns or [])
        results.append(CheckResult(check_id=check.id, passed=not problem, detail=problem[:500]))
    return results
