# 多级审批工单中心全栈交付方案

## 1. 设计与约束

技术栈：SQLite、FastAPI、React、Ant Design。

### 状态机

| 当前状态 | 操作 | 操作人 | 下一状态 |
|---|---|---|---|
| `draft` | 提交 | 申请人 | `pending`，指向首位审批人 |
| `pending` | 通过，尚有下一位 | 当前审批人 | `pending`，推进审批步骤 |
| `pending` | 最后一位通过 | 当前审批人 | `approved` |
| `pending` | 驳回，理由非空 | 当前审批人 | `rejected` |

`approved`、`rejected` 为终态，本版不支持重新提交。

### 幂等和并发规则

- 审批必须携带 `X-Idempotency-Key`。
- 同一键、同一规范化请求：返回首次成功响应，不重复更新、不重复写日志。
- 同一键用于不同工单、身份、动作、版本或理由：返回 `409`。
- 不同键竞争同一工单版本：最多一个成功。
- 工单更新、审批日志、首次响应快照在同一事务中提交。
- `version` 在提交及每次审批成功后递增。
- 提交、创建接口本版不提供幂等承诺；幂等范围为 `approve/reject`。
- SQLite 使用 `BEGIN IMMEDIATE` 串行化写事务，适用于单机中小规模部署。

---

## 2. SQLite DDL：`schema.sql`

保留前序建表与约束：

```sql
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL CHECK (length(trim(title)) > 0),
    state TEXT NOT NULL DEFAULT 'draft'
        CHECK (state IN ('draft', 'pending', 'approved', 'rejected')),
    requester TEXT NOT NULL,
    current_approver TEXT,
    approvers TEXT NOT NULL, -- 服务端校验的有序审批人 JSON 数组
    approval_step INTEGER NOT NULL DEFAULT 0 CHECK (approval_step >= 0),
    version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
    CHECK (
        (state = 'pending' AND current_approver IS NOT NULL)
        OR (state <> 'pending' AND current_approver IS NULL)
    )
);

CREATE TABLE approval_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id),
    actor TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('approve', 'reject')),
    reason TEXT NOT NULL DEFAULT '',
    idempotency_key TEXT NOT NULL UNIQUE
        CHECK (length(trim(idempotency_key)) > 0),
    request_json TEXT NOT NULL,
    response_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (action <> 'reject' OR length(trim(reason)) > 0)
);

CREATE INDEX idx_tickets_state ON tickets(state);
CREATE INDEX idx_logs_ticket ON approval_logs(ticket_id, id);
```

---

## 3. FastAPI：`main.py`

完整保留前序核心逻辑，补齐被截断的审批事务，并增加认证接入、当前用户和列表接口。

以下示例验证上游签发的 JWT，不提供登录/令牌签发功能；生产应对接既有身份系统。不得将客户端自报的用户 ID 当作身份。

```python
import json
import os
import sqlite3
from contextlib import contextmanager
from typing import Annotated, Literal

import jwt
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

app = FastAPI()
DB = "tickets.db"


# 新增：可信 JWT 认证中间件。
# 没有 Authorization 时交给依赖返回 401，也便于测试覆盖认证依赖。
@app.middleware("http")
async def jwt_auth(request: Request, call_next):
    authorization = request.headers.get("Authorization")
    if authorization:
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not token:
            return JSONResponse({"detail": "认证格式错误"}, status_code=401)

        secret = os.getenv("JWT_SECRET")
        if not secret:
            return JSONResponse({"detail": "认证服务未配置"}, status_code=503)

        try:
            claims = jwt.decode(
                token,
                secret,
                algorithms=["HS256"],
                audience=os.getenv("JWT_AUDIENCE", "ticket-center"),
                issuer=os.getenv("JWT_ISSUER", "company-auth"),
                options={"require": ["sub", "exp", "iss", "aud"]},
            )
            if not isinstance(claims["sub"], str) or not claims["sub"].strip():
                raise ValueError("无效用户")
            request.state.user_id = claims["sub"]
        except (jwt.InvalidTokenError, ValueError):
            return JSONResponse({"detail": "令牌无效或已过期"}, status_code=401)

    return await call_next(request)


def fail(status, detail):
    raise HTTPException(status, detail)


def authenticated_user(request: Request) -> str:
    # 必须由可信认证中间件验证会话/JWT 后设置；禁止直接信任客户端身份头。
    actor = getattr(request.state, "user_id", None)
    if not actor:
        fail(401, "未认证")
    return str(actor)


User = Annotated[str, Depends(authenticated_user)]
Key = Annotated[
    str, Header(alias="X-Idempotency-Key", min_length=1, max_length=200)
]


@contextmanager
def transaction():
    db = sqlite3.connect(DB, timeout=10, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    try:
        db.execute("BEGIN IMMEDIATE")
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def ticket(db, ticket_id):
    row = db.execute(
        "SELECT * FROM tickets WHERE id = ?", (ticket_id,)
    ).fetchone()
    if row is None:
        fail(404, "工单不存在")
    return dict(row)


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":"))


class NewTicket(BaseModel):
    title: str = Field(min_length=1)
    approvers: list[str] = Field(min_length=1)

    @field_validator("title")
    @classmethod
    def valid_title(cls, value):
        if not value.strip():
            raise ValueError("标题不能为空")
        return value.strip()

    @field_validator("approvers")
    @classmethod
    def valid_approvers(cls, values):
        if any(not value.strip() for value in values):
            raise ValueError("审批人不能为空")
        return [value.strip() for value in values]


class Version(BaseModel):
    version: int = Field(ge=0)


class Decision(Version):
    reason: str = ""


@app.post("/tickets", status_code=201)
def create(body: NewTicket, actor: User):
    # 正式环境还应通过组织目录/审批策略校验审批链，不能任意指定审批人。
    with transaction() as db:
        cursor = db.execute(
            """INSERT INTO tickets(title, requester, approvers)
               VALUES (?, ?, ?)""",
            (body.title, actor, encode(body.approvers)),
        )
        return ticket(db, cursor.lastrowid)


@app.post("/tickets/{ticket_id}/submit")
def submit(ticket_id: int, body: Version, actor: User):
    with transaction() as db:
        t = ticket(db, ticket_id)
        if t["requester"] != actor:
            fail(403, "仅申请人可提交")
        if t["state"] != "draft" or t["version"] != body.version:
            fail(409, "状态或版本冲突")
        first = json.loads(t["approvers"])[0]
        changed = db.execute(
            """UPDATE tickets SET state='pending', current_approver=?,
                      version=version+1
               WHERE id=? AND state='draft' AND version=?""",
            (first, ticket_id, body.version),
        ).rowcount
        if changed != 1:
            fail(409, "并发更新冲突")
        return ticket(db, ticket_id)


def decide(ticket_id, body, actor, key, action):
    if not key.strip():
        fail(422, "幂等键不能为空")
    reason = body.reason.strip()
    if action == "reject" and not reason:
        fail(422, "驳回原因不能为空")

    fingerprint = encode({
        "ticket_id": ticket_id,
        "actor": actor,
        "action": action,
        "version": body.version,
        "reason": reason,
    })

    with transaction() as db:
        old = db.execute(
            "SELECT * FROM approval_logs WHERE idempotency_key=?", (key,)
        ).fetchone()
        # 先重放：工单已推进或终结时，同一身份同一请求仍返回原结果。
        if old:
            if old["request_json"] != fingerprint:
                fail(409, "幂等键已用于其他请求")
            return json.loads(old["response_json"])

        t = ticket(db, ticket_id)
        if t["state"] != "pending":
            fail(409, "当前状态不允许审批")
        if t["current_approver"] != actor:
            fail(403, "仅当前审批人可审批")
        if t["version"] != body.version:
            fail(409, "版本冲突")

        chain = json.loads(t["approvers"])
        step = t["approval_step"]
        state, next_actor = "rejected", None
        if action == "approve":
            step += 1
            state = "pending" if step < len(chain) else "approved"
            next_actor = chain[step] if state == "pending" else None

        changed = db.execute(
            """UPDATE tickets
               SET state=?, current_approver=?, approval_step=?,
                   version=version+1
               WHERE id=? AND state='pending'
                 AND current_approver=? AND version=?""",
            (state, next_actor, step, ticket_id, actor, body.version),
        ).rowcount
        if changed != 1:
            fail(409, "并发更新冲突")

        result = ticket(db, ticket_id)
        db.execute(
            """INSERT INTO approval_logs(
                   ticket_id, actor, action, reason, idempotency_key,
                   request_json, response_json
               ) VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (
                ticket_id, actor, action, reason, key,
                fingerprint, encode(result),
            ),
        )
        return result


@app.post("/tickets/{ticket_id}/approve")
def approve(ticket_id: int, body: Decision, actor: User, key: Key):
    return decide(ticket_id, body, actor, key, "approve")


@app.post("/tickets/{ticket_id}/reject")
def reject(ticket_id: int, body: Decision, actor: User, key: Key):
    return decide(ticket_id, body, actor, key, "reject")


@app.get("/me")
def me(actor: User):
    return {"id": actor}


# 列表只暴露本人申请或审批链包含本人的工单。
# SQLite 需要支持 json_each；现代 SQLite 通常已内置 JSON 功能。
@app.get("/tickets")
def list_tickets(
    actor: User,
    state: Literal["draft", "pending", "approved", "rejected"] | None = None,
    limit: Annotated[int, Field(ge=1, le=100)] = 20,
    offset: Annotated[int, Field(ge=0)] = 0,
):
    where = """
        (requester = ? OR EXISTS (
            SELECT 1 FROM json_each(tickets.approvers) a
            WHERE a.value = ?
        ))
    """
    args = [actor, actor]
    if state is not None:
        where += " AND state = ?"
        args.append(state)

    db = sqlite3.connect(DB, timeout=10)
    db.row_factory = sqlite3.Row
    try:
        # 两次查询共用读事务，保持分页总数与结果的快照一致。
        db.execute("BEGIN")
        total = db.execute(
            f"SELECT COUNT(*) FROM tickets WHERE {where}", args
        ).fetchone()[0]
        items = db.execute(
            f"""SELECT * FROM tickets WHERE {where}
                ORDER BY id DESC LIMIT ? OFFSET ?""",
            [*args, limit, offset],
        ).fetchall()
        return {"items": [dict(row) for row in items], "total": total}
    finally:
        db.close()
```

### 接口清单

| 方法 | 路径 | 请求/用途 |
|---|---|---|
| GET | `/me` | 获取已认证用户 |
| GET | `/tickets?state=pending&limit=20&offset=0` | 权限内列表、状态筛选、分页 |
| POST | `/tickets` | `{title, approvers}` |
| POST | `/tickets/{id}/submit` | `{version}` |
| POST | `/tickets/{id}/approve` | `{version, reason?}`，必须携带幂等键 |
| POST | `/tickets/{id}/reject` | `{version, reason}`，理由非空，必须携带幂等键 |

> 所有工单写操作均在服务端校验权限。前端按钮显隐仅改善体验，不构成授权控制。

---

## 4. React + Ant Design：`TicketWorkbench.tsx`

特性：

- 状态筛选、服务端分页、当前审批人展示。
- 只允许当前审批人操作。
- 点击后同步加锁，避免 React 状态尚未更新时的快速连点。
- 每次新审批生成一个幂等键。
- 网络异常、超时、`5xx` 等不确定结果保留原键与原请求，点击“重试原操作”重放。
- 驳回弹窗强制输入非空白理由，后端再次校验。
- 列表请求支持取消，避免切换筛选时旧响应覆盖新结果。
- `accessToken` 来自宿主登录流程，身份由 `/me` 获取。

```tsx
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  message,
} from "antd";
import type { ColumnsType } from "antd/es/table";

type TicketState = "draft" | "pending" | "approved" | "rejected";
type Action = "approve" | "reject";

interface Ticket {
  id: number;
  title: string;
  state: TicketState;
  requester: string;
  current_approver: string | null;
  approvers: string; // 与前序后端一致：JSON 字符串
  approval_step: number;
  version: number;
}

interface PendingDecision {
  ticketId: number;
  action: Action;
  key: string;
  body: { version: number; reason: string };
}

class ApiError extends Error {
  constructor(public status: number, detail: string) {
    super(detail);
  }
}

const labels: Record<TicketState, string> = {
  draft: "草稿",
  pending: "审批中",
  approved: "已通过",
  rejected: "已驳回",
};

const colors: Record<TicketState, string> = {
  draft: "default",
  pending: "processing",
  approved: "success",
  rejected: "error",
};

export default function TicketWorkbench({
  accessToken,
}: {
  accessToken: string;
}) {
  const [msg, contextHolder] = message.useMessage();
  const [actor, setActor] = useState("");
  const [authError, setAuthError] = useState("");
  const [rows, setRows] = useState<Ticket[]>([]);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<TicketState>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<Set<number>>(new Set());
  const [rejecting, setRejecting] = useState<Ticket | null>(null);
  const [form] = Form.useForm<{ reason: string }>();

  // ref 同步加锁；pending 同时保存请求快照，不能重试时重新读取新版本。
  const locks = useRef(new Set<number>());
  const pending = useRef(new Map<number, PendingDecision>());

  const api = useCallback(
    async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${accessToken}`);
      if (init.body) headers.set("Content-Type", "application/json");

      // 超时也视为“结果未知”，审批必须使用原键重试。
      const timeout = new AbortController();
      const timer = window.setTimeout(() => timeout.abort(), 15000);
      try {
        const response = await fetch(path, {
          ...init,
          headers,
          signal: init.signal ?? timeout.signal,
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const detail =
            typeof data.detail === "string"
              ? data.detail
              : JSON.stringify(data.detail ?? "请求失败");
          throw new ApiError(response.status, detail);
        }
        return data as T;
      } finally {
        window.clearTimeout(timer);
      }
    },
    [accessToken],
  );

  useEffect(() => {
    const controller = new AbortController();
    setActor("");
    setAuthError("");
    api<{ id: string }>("/me", { signal: controller.signal })
      .then((result) => setActor(result.id))
      .catch((error: Error) => {
        if (!controller.signal.aborted) setAuthError(error.message);
      });
    return () => controller.abort();
  }, [api]);

  useEffect(() => {
    if (!actor) return;
    const controller = new AbortController();
    const query = new URLSearchParams({
      limit: String(pageSize),
      offset: String((page - 1) * pageSize),
    });
    if (state) query.set("state", state);

    setLoading(true);
    setListError("");
    api<{ items: Ticket[]; total: number }>(`/tickets?${query}`, {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) {
          setRows(result.items);
          setTotal(result.total);
        }
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setListError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [actor, api, state, page, pageSize, revision]);

  async function execute(operation: PendingDecision): Promise<boolean> {
    const id = operation.ticketId;
    if (locks.current.has(id)) return false;

    locks.current.add(id);
    pending.current.set(id, operation);
    setBusy(new Set(locks.current));

    try {
      await api<Ticket>(`/tickets/${id}/${operation.action}`, {
        method: "POST",
        headers: { "X-Idempotency-Key": operation.key },
        body: JSON.stringify(operation.body),
      });
      pending.current.delete(id);
      msg.success(operation.action === "approve" ? "审批成功" : "已驳回");
      return true;
    } catch (error) {
      // 确定性的业务拒绝不重试原操作；刷新后重新决策。
      // 408/429/5xx/网络错误保留请求，避免未知提交结果下换键。
      const definitive =
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        ![408, 429].includes(error.status);

      if (definitive) {
        pending.current.delete(id);
        msg.error(error.message);
      } else {
        msg.warning("结果尚未确认，请点击“重试原操作”，不要创建新请求");
      }
      return false;
    } finally {
      locks.current.delete(id);
      setBusy(new Set(locks.current));
      setRevision((value) => value + 1);
    }
  }

  function decide(ticket: Ticket, action: Action, reason = "") {
    const saved = pending.current.get(ticket.id);
    return execute(
      saved ?? {
        ticketId: ticket.id,
        action,
        key: crypto.randomUUID(),
        body: { version: ticket.version, reason: reason.trim() },
      },
    );
  }

  async function confirmReject() {
    if (!rejecting || locks.current.has(rejecting.id)) return;
    try {
      const values = await form.validateFields();
      const accepted = await decide(rejecting, "reject", values.reason);
      // 未知结果已有表格重试入口，关闭弹窗，避免修改原请求理由。
      if (accepted || pending.current.has(rejecting.id)) {
        setRejecting(null);
        form.resetFields();
      }
    } catch {
      // Antd 在字段下展示校验错误，弹窗保持打开。
    }
  }

  const columns: ColumnsType<Ticket> = [
    { title: "编号", dataIndex: "id", width: 90 },
    { title: "标题", dataIndex: "title", ellipsis: true },
    {
      title: "状态",
      dataIndex: "state",
      render: (value: TicketState) => (
        <Tag color={colors[value]}>{labels[value]}</Tag>
      ),
    },
    { title: "申请人", dataIndex: "requester" },
    {
      title: "当前审批人",
      dataIndex: "current_approver",
      render: (value: string | null) => value ?? "—",
    },
    { title: "版本", dataIndex: "version", width: 80 },
    {
      title: "操作",
      key: "actions",
      width: 210,
      render: (_, record) => {
        const saved = pending.current.get(record.id);
        // 即使首次请求已推进工单，也允许当前会话重放原请求确认结果。
        if (saved) {
          return (
            <Button
              loading={busy.has(record.id)}
              onClick={() => void execute(saved)}
            >
              重试原操作
            </Button>
          );
        }

        if (
          record.state !== "pending" ||
          record.current_approver !== actor
        ) {
          return "—";
        }

        return (
          <Space>
            <Button
              type="primary"
              loading={busy.has(record.id)}
              onClick={() => void decide(record, "approve")}
            >
              通过
            </Button>
            <Button
              danger
              disabled={busy.has(record.id)}
              onClick={() => {
                form.resetFields();
                setRejecting(record);
              }}
            >
              驳回
            </Button>
          </Space>
        );
      },
    },
  ];

  return (
    <>
      {contextHolder}
      <Space direction="vertical" style={{ width: "100%" }} size="middle">
        <Space>
          <Select<TicketState>
            allowClear
            placeholder="全部状态"
            style={{ width: 160 }}
            value={state}
            options={Object.entries(labels).map(([value, label]) => ({
              value: value as TicketState,
              label,
            }))}
            onChange={(value) => {
              setState(value);
              setPage(1);
            }}
          />
          <Button onClick={() => setRevision((value) => value + 1)}>
            刷新
          </Button>
          <span>当前用户：{actor || "未认证"}</span>
        </Space>

        {(authError || listError) && (
          <Alert type="error" showIcon message={authError || listError} />
        )}

        <Table<Ticket>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (nextPage, nextSize) => {
              setPage(nextSize !== pageSize ? 1 : nextPage);
              setPageSize(nextSize);
            },
          }}
        />
      </Space>

      <Modal
        title={`驳回工单 #${rejecting?.id ?? ""}`}
        open={rejecting !== null}
        okText="确认驳回"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        confirmLoading={rejecting ? busy.has(rejecting.id) : false}
        closable={!rejecting || !busy.has(rejecting.id)}
        maskClosable={false}
        cancelButtonProps={{
          disabled: !!rejecting && busy.has(rejecting.id),
        }}
        onOk={() => void confirmReject()}
        onCancel={() => {
          if (rejecting && locks.current.has(rejecting.id)) return;
          setRejecting(null);
          form.resetFields();
        }}
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="reason"
            label="驳回理由"
            rules={[
              { required: true, whitespace: true, message: "请输入非空驳回理由" },
            ]}
          >
            <Input.TextArea
              rows={4}
              placeholder="请说明驳回原因"
              disabled={!!rejecting && busy.has(rejecting.id)}
            />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
```

### 前端接入说明

```tsx
import ReactDOM from "react-dom/client";
import "antd/dist/reset.css";
import TicketWorkbench from "./TicketWorkbench";

// accessToken 应由宿主认证模块获取；切换登录会话时重新挂载工作台。
export function mountWorkbench(accessToken: string, sessionId: string) {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <TicketWorkbench key={sessionId} accessToken={accessToken} />,
  );
}
```

- 前后端建议同源部署，开发环境将 `/tickets`、`/me` 代理到 FastAPI。
- `crypto.randomUUID()` 要求安全上下文，生产使用 HTTPS。
- 示例的未确认请求保存在组件内存中；页面刷新后不自动恢复。若要求跨刷新恢复，应按用户会话隔离，将完整请求快照持久化到 `sessionStorage`，并在恢复后只允许原请求重试。
- 审批回放返回的是首次响应快照，可能不是工单最新状态，因此成功后重新拉取列表。

---

## 5. 四条自动化冒烟测试：`test_smoke.py`

使用临时 SQLite 文件执行真实接口及事务逻辑。仅在测试中覆盖认证依赖，不引入可用于生产的身份伪造头。

```python
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import main as m


@pytest.fixture
def env(tmp_path, monkeypatch):
    db_path = tmp_path / "tickets.db"
    monkeypatch.setattr(m, "DB", str(db_path))

    with sqlite3.connect(db_path) as db:
        db.executescript(
            Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
        )

    identity = {"actor": "requester"}
    m.app.dependency_overrides[m.authenticated_user] = lambda: identity["actor"]
    try:
        with TestClient(m.app) as client:
            yield client, identity, db_path
    finally:
        m.app.dependency_overrides.clear()


def submitted(env, approvers=None):
    client, identity, _ = env
    identity["actor"] = "requester"
    result = client.post(
        "/tickets",
        json={"title": "采购申请", "approvers": approvers or ["a", "b"]},
    )
    assert result.status_code == 201
    draft = result.json()
    assert draft["state"] == "draft"
    assert draft["version"] == 0

    result = client.post(
        f"/tickets/{draft['id']}/submit",
        json={"version": draft["version"]},
    )
    assert result.status_code == 200
    return result.json()


def post_decision(client, ticket, action, key, reason=""):
    return client.post(
        f"/tickets/{ticket['id']}/{action}",
        headers={"X-Idempotency-Key": key},
        json={"version": ticket["version"], "reason": reason},
    )


def log_count(path):
    with sqlite3.connect(path) as db:
        return db.execute("SELECT COUNT(*) FROM approval_logs").fetchone()[0]


# 1. 创建→提交→两级通过；验证列表筛选及步骤推进。
def test_multilevel_approval_and_filter(env):
    client, identity, path = env
    ticket = submitted(env)
    assert ticket["state"] == "pending"
    assert ticket["current_approver"] == "a"
    assert ticket["version"] == 1

    identity["actor"] = "a"
    first = post_decision(client, ticket, "approve", "level-1")
    assert first.status_code == 200
    second_ticket = first.json()
    assert second_ticket["state"] == "pending"
    assert second_ticket["current_approver"] == "b"
    assert second_ticket["approval_step"] == 1
    assert second_ticket["version"] == 2

    identity["actor"] = "b"
    final = post_decision(client, second_ticket, "approve", "level-2")
    assert final.status_code == 200
    assert final.json()["state"] == "approved"
    assert final.json()["current_approver"] is None
    assert final.json()["approval_step"] == 2
    assert final.json()["version"] == 3
    assert log_count(path) == 2

    approved = client.get("/tickets", params={"state": "approved"}).json()
    pending = client.get("/tickets", params={"state": "pending"}).json()
    assert approved["total"] == 1
    assert approved["items"][0]["id"] == ticket["id"]
    assert pending["total"] == 0


# 2. 重复审批同键重放；改变动作仍用原键应冲突。
def test_idempotent_replay_and_key_conflict(env):
    client, identity, path = env
    ticket = submitted(env, ["a"])
    identity["actor"] = "a"

    first = post_decision(client, ticket, "approve", "same-key")
    replay = post_decision(client, ticket, "approve", "same-key")
    assert first.status_code == replay.status_code == 200
    assert first.json() == replay.json()
    assert replay.json()["version"] == 2
    assert log_count(path) == 1

    conflict = post_decision(
        client, ticket, "reject", "same-key", reason="调整预算"
    )
    assert conflict.status_code == 409
    assert log_count(path) == 1


# 3. 驳回空理由拦截；非空理由写入日志并进入终态。
def test_reject_reason_required(env):
    client, identity, path = env
    ticket = submitted(env)
    identity["actor"] = "a"

    blank = post_decision(client, ticket, "reject", "blank-key", reason="  ")
    assert blank.status_code == 422
    assert log_count(path) == 0

    # 失败请求未消费幂等键。
    rejected = post_decision(
        client, ticket, "reject", "blank-key", reason="  缺少预算附件  "
    )
    assert rejected.status_code == 200
    assert rejected.json()["state"] == "rejected"
    assert rejected.json()["current_approver"] is None
    assert rejected.json()["version"] == 2

    with sqlite3.connect(path) as db:
        action, reason = db.execute(
            "SELECT action, reason FROM approval_logs"
        ).fetchone()
    assert (action, reason) == ("reject", "缺少预算附件")


# 4. 非当前审批人无权限；不同键旧版本不能重复推进；终态不可再审批。
def test_permission_stale_version_and_terminal_state(env):
    client, identity, path = env

    # 连续审批人为同一账号，用于直接覆盖 version 冲突检查。
    ticket = submitted(env, ["a", "a"])

    identity["actor"] = "outsider"
    denied = post_decision(client, ticket, "approve", "forbidden")
    assert denied.status_code == 403
    assert log_count(path) == 0
    assert client.get("/tickets").json()["total"] == 0

    identity["actor"] = "a"
    first = post_decision(client, ticket, "approve", "first")
    assert first.status_code == 200

    stale = post_decision(client, ticket, "approve", "different-key")
    assert stale.status_code == 409
    assert log_count(path) == 1

    second = post_decision(client, first.json(), "approve", "second")
    assert second.status_code == 200
    assert second.json()["state"] == "approved"

    terminal = post_decision(client, second.json(), "reject", "third", "退回")
    assert terminal.status_code == 409
    assert log_count(path) == 2
```

### 页面联验检查点

上述第 2、3 条冒烟测试可同步在浏览器验证：

- 快速双击“通过”：仅产生一笔审批；网络失败后重试请求的幂等键、版本及请求体保持不变。
- 点击“驳回”，不填或仅填空格后确认：弹窗显示校验错误，不发审批请求；输入有效理由后可提交。

---

## 6. 运行与交付检查

### 后端

要求 Python 3.10+、支持 JSON 函数的 SQLite。

```bash
pip install "fastapi>=0.110,<1" "pydantic>=2,<3" \
  "uvicorn[standard]" "PyJWT>=2,<3" pytest httpx

# 首次创建数据库；已有数据库不要重复运行建表脚本。
python -c "import sqlite3; from pathlib import Path; db=sqlite3.connect('tickets.db'); db.executescript(Path('schema.sql').read_text()); db.close()"

# 与身份提供方的签发配置一致；不要提交真实密钥到仓库。
export JWT_SECRET='replace-with-a-strong-secret'
export JWT_ISSUER='company-auth'
export JWT_AUDIENCE='ticket-center'

uvicorn main:app --host 127.0.0.1 --port 8000
```

运行测试：

```bash
pytest -q test_smoke.py
```

预期：`4 passed`。

### 前端

在 React + TypeScript 项目中安装：

```bash
npm install antd
```

开发代理示例：

```ts
// vite.config.ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/tickets": "http://127.0.0.1:8000",
      "/me": "http://127.0.0.1:8000",
    },
  },
});
```

### 上线边界

- 审批链须接入组织目录及审批策略校验，示例已保留前序对应扩展位置。
- 数据库文件放在持久化本地磁盘，不建议将 SQLite WAL 放在共享网络文件系统上。
- 审批日志不提供修改、删除业务接口；生产还应配置数据库访问控制与备份。
- 大规模并发或多节点写入时迁移至 PostgreSQL，继续保留唯一幂等键、版本条件更新和事务内审计设计。