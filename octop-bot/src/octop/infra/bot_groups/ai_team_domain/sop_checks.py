"""Server-registered SOP checks. Inputs are data, never shell commands or Python source."""

from __future__ import annotations

import csv
import hashlib
import html
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from decimal import Decimal, DecimalException
from pathlib import Path
from typing import Any

from octop.infra.bot_tasks.deliverables import PLACEHOLDERS

from .common import AiTeamInputError
from .task_workspace_sync import safe_workspace_segment, workspaces_base_dir

REGISTERED_CHECKS = {
    "python_expr_gate": "Python 断言",
    "python_script_gate": "Python 数据校验",
    "deliverable_quality": "交付物质量",
    "data_reconcile": "明细对账",
    "security_audit_gate": "安全审查",
    "pytest_subset_gate": "指定测试回归",
    "preview_build": "预览构建",
}

_PLACEHOLDER = rf"{PLACEHOLDERS.pattern}|\b(?:TODO|TBD|FIXME)\b|待补充|待完善|占位符"
_AUDIT = {
    "未发现私钥": r"-----BEGIN [\w -]*PRIVATE KEY-----",
    "未发现明文凭证": (
        r"""(?:token|api[_-]?key|password|secret)["']?\s*[:=]\s*["']?[\w./+=-]{4,}"""
        r"|\bBearer\s+[\w./+=-]{6,}|\b(?:sk-|gh[pousr]_)[\w-]{10,}"
    ),
    "未发现高危 SQL": r"\b(?:drop\s+(?:database|table|schema)|truncate(?:\s+table)?|delete\s+from)\b",
    "未发现越权标识": (
        r"\b(?:bypass[_-]?(?:auth|acl)|skip[_-]?auth|grant\s+all|is_admin\s*[:=]\s*true)\b"
        r"|越权|绕过鉴权"
    ),
}

type Record = dict[str, Any]


def _check(name: str, passed: bool, actual: str = "", expect: str = "符合") -> Record:
    return {
        "item": name,
        "expect": expect,
        "actual": actual or ("符合" if passed else "不符合"),
        "pass": passed,
    }


def _result(
    check_id: str,
    checks: list[Record],
    *,
    argv: list[str] | None = None,
    process: subprocess.CompletedProcess[str] | None = None,
) -> Record:
    failures = [item["item"] for item in checks if not item["pass"]]
    code = process.returncode if process else int(bool(failures))
    passed = code == 0 and not failures
    summary = "通过" if passed else f"未通过（{'、'.join(failures) or f'退出码 {code}'}）"
    return {
        "check_id": check_id,
        "passed": passed,
        "exit_code": code,
        "summary": REGISTERED_CHECKS[check_id] + summary,
        "checks": checks,
        "command_argv": argv or [],
        "stdout_excerpt": process.stdout[:4000] if process else "",
        "stderr_excerpt": process.stderr[:4000] if process else "",
    }


def sop_input_content(context: Record, params: Record) -> str:
    for source in (context, params):
        for key in (
            "content",
            "text",
            "deliverable",
            "artifact_content",
            "output",
            "content_md",
            "deliverable_content",
            "rows",
            "csv",
            "csv_text",
            "json_text",
            "data",
        ):
            if key in source and source[key] is not None:
                value = source[key]
                return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    return ""


def _strings(value: Any) -> list[str]:
    values = [value] if isinstance(value, str) else value
    if not isinstance(values, list) or not all(isinstance(v, str) and v.strip() for v in values):
        raise AiTeamInputError("检查参数需要非空字符串列表")
    return values


def _markdown_body(content: str) -> tuple[list[str], bool]:
    """Keep code samples out of the heading and table checks."""
    lines = []
    fence = ""
    for line in content.splitlines():
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if not fence and marker:
            fence = marker[1]
            lines.append("")
        elif fence and marker and marker[1].startswith(fence) and not line[marker.end() :].strip():
            fence = ""
        elif not fence:
            lines.append(line.strip())
    return lines, not fence


def _tables_have_data(lines: list[str]) -> bool:
    for i, line in enumerate(lines):
        if not i or "|" not in lines[i - 1] or "|" not in line:
            continue
        cells = line.removeprefix("|").removesuffix("|").split("|")
        if all(re.fullmatch(r":?-+:?", c.strip()) for c in cells):
            row = lines[i + 1] if i + 1 < len(lines) else ""
            if "|" not in row or not row.strip("| \t"):
                return False
    return True


def _quality(content: str, title: str, params: Record) -> list[Record]:
    lines, closed = _markdown_body(content)
    headings = [line for line in lines if re.match(r"^#{1,6}(?=[ \t]|$)", line)]
    complete = bool(title.strip() or headings) and all(h.strip(" #\t\r") for h in headings)
    checks = [
        _check("正文非空", bool(content.strip())),
        _check("无占位符", not re.search(_PLACEHOLDER, content, re.I)),
        _check("标题完整", complete),
        _check("表格有数据行", _tables_have_data(lines)),
        _check("代码块闭合", closed),
    ]
    for key in _strings(params.get("required_keywords", [])):
        checks.append(_check(f"包含关键词「{key}」", key in content))
    for key in _strings(params.get("forbidden_keywords", [])):
        checks.append(_check(f"不包含「{key}」", key not in content))
    if "min_length" in params:
        checks.append(_check("最短正文长度", len(content.strip()) >= params["min_length"]))
    return checks


def _rows(content: str) -> list[Record]:
    content = content.lstrip("\ufeff \r\n\t")
    if content.startswith(("[", "{")):
        data = json.loads(content, parse_float=Decimal)
        if isinstance(data, dict):
            data = data.get("rows")
    else:
        reader = csv.DictReader(io.StringIO(content), strict=True)
        headers = reader.fieldnames or []
        if len(set(headers)) != len(headers):
            return []
        data = list(reader)
    if not isinstance(data, list) or any(not isinstance(row, dict) or None in row for row in data):
        return []
    return data


def _number(value: Any) -> Decimal:
    number = Decimal(str(value))
    if not number.is_finite():
        raise ValueError
    return number


def _reconcile(content: str, params: Record) -> list[Record]:
    try:
        rows = _rows(content)
    except (ValueError, csv.Error, DecimalException):
        rows = []
    if not rows:
        return [_check("JSON 或 CSV 明细有效且非空", False)]
    id_key = params.get("id_field", "id")
    amount_key = params.get("amount_field", "amount")
    if not all(isinstance(k, str) and k.strip() for k in (id_key, amount_key)):
        raise AiTeamInputError("编号和金额字段名必须为非空文本")
    ids = [
        str(value).strip()
        if isinstance(value, (str, int, Decimal)) and not isinstance(value, bool)
        else ""
        for value in (row.get(id_key) for row in rows)
    ]
    expected_rows = params.get("expected_rows")
    if expected_rows is not None and (type(expected_rows) is not int or expected_rows < 0):
        raise AiTeamInputError("预期行数必须为非负整数")
    checks = [
        _check(
            "明细行数",
            expected_rows is None or len(rows) == expected_rows,
            str(len(rows)),
            str(expected_rows) if expected_rows is not None else "大于 0",
        ),
        _check("ID 非空且不重复", all(ids) and len(ids) == len(set(ids))),
    ]
    try:
        total = sum((_number(row.get(amount_key)) for row in rows), Decimal(0))
        matches = total == _number(params.get("expected_total", total))
        checks.append(
            _check("金额合计", matches, str(total), str(params.get("expected_total", "有效金额")))
        )
    except (ValueError, DecimalException):
        checks.append(_check("金额合计", False, "金额必须是有限数字"))
    ranges = params.get("field_ranges", {})
    if not isinstance(ranges, dict):
        raise AiTeamInputError("字段范围必须是对象")
    for field, limits in ranges.items():
        if isinstance(limits, dict):
            limits = [limits.get("min"), limits.get("max")]
        if not isinstance(limits, list) or len(limits) != 2 or limits == [None, None]:
            raise AiTeamInputError("字段范围需指定最小值或最大值")
        try:
            low = _number(limits[0]) if limits[0] is not None else Decimal("-Infinity")
            high = _number(limits[1]) if limits[1] is not None else Decimal("Infinity")
            valid = all(low <= _number(row.get(field)) <= high for row in rows)
        except (ValueError, DecimalException):
            valid = False
        checks.append(_check(f"字段范围「{field}」", valid))
    return checks


# The command is constant. Even a malicious document can only become JSON on stdin.
_PROGRAM = r"""
import csv, io, json, re, sys
spec = json.load(sys.stdin)
text = spec["content"].strip()
checks = []
def check(name, passed):
    checks.append({"item": name, "pass": passed, "expect": "符合",
                   "actual": "符合" if passed else "不符合"})
if "expected" in spec:
    check("断言相等", spec.get("actual", text) == spec["expected"])
else:
    check("内容非空", bool(text))
check("正文长度", len(text) >= spec["min_length"])
check("无占位符", not re.search(spec["placeholder"], text, re.I))
for key in spec["required_keywords"]:
    check(f"包含关键词「{key}」", key in text)
if spec["format"] in ("json", "csv"):
    try:
        if spec["format"] == "json":
            data = json.loads(text)
            rows = data if isinstance(data, list) else [data]
        else:
            rows = list(csv.DictReader(io.StringIO(text), strict=True))
        check("数据格式", bool(rows))
        for key in spec["required_fields"]:
            check(f"必填字段「{key}」", all(
                isinstance(row, dict) and row.get(key) not in (None, "") for row in rows))
    except (ValueError, csv.Error):
        check("数据格式", False)
print(json.dumps(checks, ensure_ascii=False))
if not all(item["pass"] for item in checks):
    print("断言未通过", file=sys.stderr)
    sys.exit(1)
"""


def _gate_input(content: str, params: Record) -> str:
    fields = _strings(params.get("required_fields", []))
    fmt = params.get("format", "json" if fields else "text")
    if fmt not in ("json", "csv", "text") or (fields and fmt == "text"):
        raise AiTeamInputError("请为检查选择有效的数据格式")
    spec = {
        "content": content,
        "placeholder": _PLACEHOLDER,
        "format": fmt,
        "min_length": params.get("min_length", 0),
        "required_fields": fields,
        "required_keywords": _strings(params.get("required_keywords", [])),
    }
    for key in ("actual", "expected"):
        if key in params:
            spec[key] = params[key]
    return json.dumps(spec)


def task_check_directory(task: Record) -> Path:
    meta = json.loads(task["code_context_json"] or "{}").get("task_workspace") or {}
    root = workspaces_base_dir().resolve()
    scope = root / str(task["user_id"]) / safe_workspace_segment(task["group_id"])
    path = Path(meta.get("work_dir") or "")
    if not path.is_absolute() or not path.resolve().is_relative_to(scope):
        raise AiTeamInputError("仅可在该任务的隔离工作区执行测试")
    return path.resolve()


def _test_arguments(
    work_dir: Path | str | None, params: Record, report: Path
) -> tuple[Path, list[str]]:
    if not work_dir or not Path(work_dir).is_dir():
        raise AiTeamInputError("需要指定可用的任务工作区")
    root = Path(work_dir).resolve()
    paths = _strings(params.get("paths", params.get("test_paths", [])))
    if not paths:
        raise AiTeamInputError("请指定测试路径")
    argv = [sys.executable, "-m", "pytest", "-q", "--confcutdir=.", f"--junitxml={report}", "--"]
    for raw in paths:
        filename, _, selector = raw.partition("::")
        path = Path(filename)
        if path.anchor or ".." in path.parts or raw.startswith(("-", "@")):
            raise AiTeamInputError("仅允许工作区内的相对测试路径")
        resolved = (root / path).resolve()
        if (
            not resolved.is_relative_to(root)
            or not resolved.is_file()
            or not re.fullmatch(r"(?:test_.*|.*_test)\.py", resolved.name)
            or (selector and not re.fullmatch(r"\w+(?:::\w+)*", selector))
        ):
            raise AiTeamInputError("测试文件或测试用例路径无效")
        argv.append(str(resolved) + ("::" + selector if selector else ""))
    return root, argv


def _run_check(
    argv: list[str], *, cwd: Path | None = None, stdin: str = ""
) -> subprocess.CompletedProcess[str]:
    keep = {"SYSTEMROOT", "PATH", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL"}
    env = {k: v for k, v in os.environ.items() if k.upper() in keep}
    env["PYTEST_DISABLE_PLUGIN_AUTOLOAD"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    try:
        return subprocess.run(
            argv,
            cwd=cwd,
            env=env,
            input=stdin,
            shell=False,
            capture_output=True,
            timeout=60,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise AiTeamInputError("自动检查超时，未取得退出码") from exc


def _process_check(
    check_id: str, content: str, params: Record, work_dir: Path | str | None
) -> Record:
    if check_id == "pytest_subset_gate":
        with tempfile.TemporaryDirectory(prefix="octop-sop-pytest-") as tmp:
            report = Path(tmp) / "results.xml"
            cwd, argv = _test_arguments(work_dir, params, report)
            proc = _run_check(argv, cwd=cwd)
            checks = [_check("指定测试", proc.returncode == 0)]
            if proc.returncode == 0:
                try:
                    cases = ET.parse(report).iter("testcase")
                    passed = sum(
                        1
                        for case in cases
                        if all(case.find(tag) is None for tag in ("skipped", "failure", "error"))
                    )
                    checks.append(_check("至少一个用例通过", passed > 0, str(passed), "≥ 1"))
                except (OSError, ET.ParseError):
                    checks.append(_check("测试报告有效", False))
    else:
        argv = [sys.executable, "-I", "-X", "utf8", "-c", _PROGRAM]
        proc = _run_check(argv, stdin=_gate_input(content, params))
        try:
            checks = json.loads(proc.stdout)
        except ValueError:
            checks = [_check("检查程序返回有效结果", False)]
    return _result(check_id, checks, argv=argv, process=proc)


def build_preview_artifact(
    content: str, *, title: str = "交付物预览", preview_format: str = "html", summary: str = ""
) -> Record:
    title = title.strip() or "交付物预览"
    if not content.strip():
        raise AiTeamInputError("请先提供要预览的交付物")
    summary = summary.strip() or " ".join(content.split())[:160]
    if preview_format == "html":
        mime = "text/html"
        heading = html.escape(title)
        body = (
            '<!doctype html><html lang="zh"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            f"<title>{heading}</title><style>"
            "body{max-width:52rem;margin:3rem auto;padding:0 1.5rem;font:16px/1.7 system-ui}"
            "aside{background:#edf5fc;color:#214569;padding:1rem;border-left:4px solid #17689b}"
            "article{margin-top:2rem;white-space:pre-wrap;overflow-wrap:anywhere}"
            f"</style></head><body><h1>{heading}</h1><aside>{html.escape(summary)}</aside>"
            f"<article>{html.escape(content)}</article></body></html>"
        )
    elif preview_format in ("markdown", "md"):
        mime = "text/markdown"
        body = f"# {title}\n\n> {summary}\n\n---\n\n{content}\n"
    elif preview_format == "json":
        mime = "application/json"
        body = json.dumps(
            {"title": title, "summary": summary, "content": content}, ensure_ascii=False
        )
    else:
        raise AiTeamInputError("预览格式仅支持 HTML、Markdown 或 JSON")
    encoded = body.encode("utf-8")
    return {
        "title": title,
        "mime_type": mime,
        "content_text": body,
        "sha256": hashlib.sha256(encoded).hexdigest(),
        "size_bytes": len(encoded),
    }


def execute_registered_check(
    check_id: str,
    params: Record,
    *,
    task_context: Record | None = None,
    work_dir: Path | str | None = None,
) -> Record:
    """Run a registered gate. Only server-owned task metadata may supply work_dir."""
    if check_id not in REGISTERED_CHECKS:
        raise AiTeamInputError("未知的自动检查")
    if params.keys() & {"code", "script", "expr", "expression", "command", "argv", "work_dir"}:
        raise AiTeamInputError("自动检查仅接受结构化数据参数")
    minimum = params.get("min_length", 0)
    if type(minimum) is not int or minimum < 0:
        raise AiTeamInputError("最短正文长度必须为非负整数")
    context = task_context or {}
    content = sop_input_content(context, params)
    title = str(context.get("title") or params.get("title") or "")
    if check_id == "deliverable_quality":
        checks = _quality(content, title, params)
    elif check_id == "data_reconcile":
        checks = _reconcile(content, params)
    elif check_id == "security_audit_gate":
        for key in ("changes", "diff", "change_text"):
            if context.get(key):
                content += "\n" + sop_input_content({"content": context[key]}, {})
        checks = [_check("审查内容非空", bool(content.strip()))]
        checks += [
            _check(name, not re.search(pattern, content, re.I)) for name, pattern in _AUDIT.items()
        ]
    elif check_id == "preview_build":
        artifact = build_preview_artifact(
            content,
            title=title,
            preview_format=params.get("preview_format", "html"),
            summary=str(context.get("summary") or ""),
        )
        return {**_result(check_id, [_check("生成预览", True)]), "artifact": artifact}
    else:
        return _process_check(check_id, content, params, work_dir)
    return _result(check_id, checks)
