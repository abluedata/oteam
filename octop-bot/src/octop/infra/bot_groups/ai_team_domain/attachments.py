"""Bounded, resource-safe document text extraction for AI Team task inputs."""

from __future__ import annotations

import csv
import io
import json
import tempfile
import zipfile
from pathlib import Path
from typing import Any

from octop.infra.knowledge.parse import _docx_body_text, _html_text
from octop.infra.utils.locale import Locale, normalize_locale

from .common import AiTeamInputError

MAX_TASK_ATTACHMENT_CHARS = 50_000
MAX_OOXML_UNCOMPRESSED_BYTES = 40 * 1024 * 1024
MAX_OOXML_ENTRIES = 2_000
MAX_TEXT_DECODE_BYTES = 256 * 1024

_PLAIN_TEXT_SUFFIXES = {
    ".md",
    ".markdown",
    ".txt",
    ".rst",
    ".yaml",
    ".yml",
    ".jsonl",
    ".xml",
    ".log",
}
_OOXML_SUFFIXES = {".docx", ".pptx", ".xlsx", ".xlsm"}
_TEXT_ENCODINGS = ("utf-8-sig", "gb18030")


def _msg(locale: Locale, zh: str, en: str) -> str:
    return en if locale == "en" else zh


def _check_ooxml_bounds(data: bytes, safe_name: str, locale: Locale) -> None:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            infos = archive.infolist()
            if len(infos) > MAX_OOXML_ENTRIES:
                raise AiTeamInputError(
                    _msg(
                        locale,
                        f"文件「{safe_name}」内部结构条目过多，请拆分后再上传",
                        f"File '{safe_name}' contains too many archive entries; please split it first.",
                    )
                )
            total_uncompressed = sum(max(0, info.file_size) for info in infos)
            if total_uncompressed > MAX_OOXML_UNCOMPRESSED_BYTES:
                raise AiTeamInputError(
                    _msg(
                        locale,
                        f"文件「{safe_name}」展开体积过大，请精简后再上传",
                        f"File '{safe_name}' expands beyond the safe memory limit; please upload a smaller document.",
                    )
                )
    except zipfile.BadZipFile as exc:
        raise AiTeamInputError(
            _msg(
                locale,
                f"解析文件「{safe_name}」失败：文档文件已损坏或格式不匹配",
                f"Failed to parse '{safe_name}': corrupted or invalid Office archive.",
            )
        ) from exc


def _decode_bounded_bytes(data: bytes, max_bytes: int = MAX_TEXT_DECODE_BYTES) -> tuple[str, bool]:
    clipped = len(data) > max_bytes
    chunk = data[:max_bytes]
    for encoding in _TEXT_ENCODINGS:
        if clipped and encoding == "utf-8-sig":
            # Trim up to 3 trailing incomplete UTF-8 continuation bytes on a sliced buffer.
            for trim in range(4):
                sub = chunk[:-trim] if trim else chunk
                try:
                    return sub.decode(encoding), True
                except UnicodeDecodeError:
                    continue
        else:
            try:
                return chunk.decode(encoding), clipped
            except UnicodeDecodeError:
                continue
    return chunk.decode("utf-8", errors="replace"), clipped


def _collect_chunks_bounded(chunks: Any, limit: int) -> tuple[str, bool]:
    parts: list[str] = []
    total = 0
    truncated = False
    for raw in chunks:
        if not raw:
            continue
        piece = str(raw)
        if not piece:
            continue
        if parts:
            total += 1  # newline separator
        parts.append(piece)
        total += len(piece)
        if total > limit:
            truncated = True
            break
    joined = "\n".join(parts)
    if len(joined) > limit:
        return joined[:limit], True
    return joined, truncated


def _extract_delimited_bounded(data: bytes, delimiter: str, limit: int) -> tuple[str, bool]:
    text, byte_clipped = _decode_bounded_bytes(
        data, max_bytes=max(MAX_TEXT_DECODE_BYTES, limit * 4)
    )
    reader = csv.reader(io.StringIO(text), delimiter=delimiter)

    def _rows() -> Any:
        for row in reader:
            cells = [cell.strip() for cell in row]
            if any(cells):
                yield "\t".join(cells)

    out, char_trunc = _collect_chunks_bounded(_rows(), limit)
    return out, (byte_clipped or char_trunc)


def _extract_xlsx_bounded(data: bytes, limit: int) -> tuple[str, bool]:
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    try:
        parts: list[str] = []
        total = 0
        truncated = False
        for sheet in wb.worksheets:
            header = f"## {sheet.title}"
            parts.append(header)
            total += len(header) + 1
            for row in sheet.iter_rows(values_only=True):
                cells = ["" if v is None else str(v).strip() for v in row]
                if not any(cells):
                    continue
                line = "\t".join(cells)
                parts.append(line)
                total += len(line) + 1
                if total > limit:
                    truncated = True
                    break
            if truncated:
                break
        joined = "\n".join(parts)
        if len(joined) > limit:
            return joined[:limit], True
        return joined, truncated
    finally:
        wb.close()


def _extract_xls_bounded(data: bytes, limit: int) -> tuple[str, bool]:
    import xlrd

    book = xlrd.open_workbook(file_contents=data)
    parts: list[str] = []
    total = 0
    truncated = False
    for sheet in book.sheets():
        header = f"## {sheet.name}"
        parts.append(header)
        total += len(header) + 1
        for r_idx in range(sheet.nrows):
            cells = [str(sheet.cell_value(r_idx, c_idx)).strip() for c_idx in range(sheet.ncols)]
            if not any(cells):
                continue
            line = "\t".join(cells)
            parts.append(line)
            total += len(line) + 1
            if total > limit:
                truncated = True
                break
        if truncated:
            break
    joined = "\n".join(parts)
    if len(joined) > limit:
        return joined[:limit], True
    return joined, truncated


def _extract_pdf_bounded(data: bytes, limit: int) -> tuple[str, bool]:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))

    def _pages() -> Any:
        for page in reader.pages:
            yield page.extract_text() or ""

    return _collect_chunks_bounded(_pages(), limit)


def _extract_pptx_bounded(data: bytes, limit: int) -> tuple[str, bool]:
    from pptx import Presentation

    deck = Presentation(io.BytesIO(data))

    def _shapes() -> Any:
        for slide in deck.slides:
            for shape in slide.shapes:
                if hasattr(shape, "text") and shape.text:
                    yield shape.text

    return _collect_chunks_bounded(_shapes(), limit)


def _extract_docx_bounded(data: bytes, limit: int) -> tuple[str, bool]:
    from docx import Document

    doc = Document(io.BytesIO(data))
    full = _docx_body_text(doc.element.body, doc.part)
    if len(full) > limit:
        return full[:limit], True
    return full, False


def extract_task_attachment_text(
    filename: str,
    data: bytes,
    *,
    max_chars: int = MAX_TASK_ATTACHMENT_CHARS,
    locale: str | Locale = "zh",
) -> dict[str, Any]:
    """Extract bounded plain/Markdown text from a supported task attachment."""
    loc = normalize_locale(str(locale))
    default_name = "task-input.txt" if loc == "en" else "任务输入资料.txt"
    safe_name = Path(filename or default_name).name.strip() or default_name
    if not data:
        raise AiTeamInputError(
            _msg(
                loc,
                f"文件「{safe_name}」内容为空",
                f"File '{safe_name}' is empty.",
            )
        )

    suffix = Path(safe_name).suffix.lower()
    if suffix in _OOXML_SUFFIXES:
        _check_ooxml_bounds(data, safe_name, loc)

    text = ""
    pre_truncated = False
    try:
        if suffix in _PLAIN_TEXT_SUFFIXES:
            text, pre_truncated = _decode_bounded_bytes(
                data, max_bytes=max(MAX_TEXT_DECODE_BYTES, max_chars * 4)
            )
        elif suffix == ".json":
            raw, pre_truncated = _decode_bounded_bytes(
                data, max_bytes=max(MAX_TEXT_DECODE_BYTES, max_chars * 4)
            )
            if not pre_truncated:
                try:
                    text = json.dumps(json.loads(raw), ensure_ascii=False, indent=2)
                except json.JSONDecodeError:
                    text = raw
            else:
                text = raw
        elif suffix in {".html", ".htm"}:
            raw, pre_truncated = _decode_bounded_bytes(
                data, max_bytes=max(MAX_TEXT_DECODE_BYTES, max_chars * 6)
            )
            text = _html_text(raw)
        elif suffix == ".csv":
            text, pre_truncated = _extract_delimited_bounded(data, ",", max_chars)
        elif suffix == ".tsv":
            text, pre_truncated = _extract_delimited_bounded(data, "\t", max_chars)
        elif suffix == ".pdf":
            text, pre_truncated = _extract_pdf_bounded(data, max_chars)
        elif suffix == ".docx":
            text, pre_truncated = _extract_docx_bounded(data, max_chars)
        elif suffix == ".pptx":
            text, pre_truncated = _extract_pptx_bounded(data, max_chars)
        elif suffix in {".xlsx", ".xlsm"}:
            text, pre_truncated = _extract_xlsx_bounded(data, max_chars)
        elif suffix == ".xls":
            text, pre_truncated = _extract_xls_bounded(data, max_chars)
        elif suffix in {".doc", ".wps"}:
            from octop.infra.utils.anydoc_convert import extract_markdown_file

            with tempfile.TemporaryDirectory(prefix="octop-task-file-") as tmp_dir:
                tmp_path = Path(tmp_dir) / f"upload{suffix}"
                tmp_path.write_bytes(data)
                text = extract_markdown_file(tmp_path)
        elif b"\x00" not in data[:4096]:
            text, pre_truncated = _decode_bounded_bytes(
                data, max_bytes=max(MAX_TEXT_DECODE_BYTES, max_chars * 4)
            )
        else:
            raise AiTeamInputError(
                _msg(
                    loc,
                    f"暂不支持解析「{safe_name}」，请上传 PDF、Word、Excel、PPTX、Markdown、TXT、CSV 或 JSON 等文档",
                    f"Unsupported file format for '{safe_name}'. Please upload PDF, Word, Excel, PPTX, Markdown, TXT, CSV, or JSON.",
                )
            )
    except ValueError:
        raise
    except Exception as exc:
        raise AiTeamInputError(
            _msg(
                loc,
                f"解析文件「{safe_name}」失败：{exc}",
                f"Failed to parse '{safe_name}': {exc}",
            )
        ) from exc

    cleaned = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not cleaned:
        raise AiTeamInputError(
            _msg(
                loc,
                f"未能从「{safe_name}」提取到文本内容（若是纯图片扫描件，请补充文字说明）",
                f"No extractable text found in '{safe_name}' (for scanned image-only PDFs, please add text notes).",
            )
        )
    truncated = pre_truncated or len(cleaned) > max_chars
    if len(cleaned) > max_chars:
        cleaned = cleaned[:max_chars]
    return {
        "name": safe_name,
        "content": cleaned,
        "truncated": truncated,
        "char_count": len(cleaned),
    }
