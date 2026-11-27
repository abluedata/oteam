# 员工通讯录管理（CRUD）全栈交付与验收方案（v2）

本版保留 SQLite 建表 SQL、FastAPI 精简后端及 React + Ant Design 核心页面，明确补齐：

- POST 工号冲突的 HTTP `409` 响应及具体响应体：`{"detail":"工号已存在"}`。
- 删除操作的完整 `Popconfirm` TSX 实现，包含取消、确认、防重复提交及列表刷新。
- 5 条可执行的 Playwright 冒烟测试及对应验收标准。

## 1. 需求与接口约定

| 要求 | 实现与验收依据 |
|---|---|
| 员工字段 | `name、emp_no、department、email、status`；数据库额外保存主键、删除标记和时间戳 |
| 工号全公司唯一 | 数据库 `UNIQUE`；新增、编辑冲突均返回 `409`；前端工号字段显示“工号已存在” |
| 分页搜索 | 姓名或工号关键词搜索；前端 300ms 防抖，关键词变化后回到第一页 |
| 新增、编辑 | 共用 Modal 表单；所有业务字段必填，校验邮箱格式 |
| 删除 | `Popconfirm` 二次确认；取消不发请求；确认后仅设置 `is_deleted=1` |
| 已删除数据 | 列表不可见，编辑、重复删除返回 `404`；**工号仍被占用，不允许复用** |
| 状态 | 仅允许“在职”“离职” |

### 1.1 REST 接口

| 方法 | 路径 | 成功结果 | 主要错误 |
|---|---|---|---|
| GET | `/api/employees?q=&page=1&page_size=20` | `200 {items,total,page,page_size}` | 参数错误 `422` |
| POST | `/api/employees` | `201`，返回员工对象 | 工号冲突 `409`，校验失败 `422` |
| PUT | `/api/employees/{id}` | `200`，返回员工对象 | 不存在 `404`，冲突 `409` |
| DELETE | `/api/employees/{id}` | `204`，无响应体 | 不存在或已删除 `404` |

POST、PUT 使用相同请求结构，PUT 完整替换业务字段：

```json
{
  "name": "张三",
  "emp_no": "EMP001",
  "department": "研发部",
  "email": "zhangsan@example.com",
  "status": "在职"
}
```

### 1.2 POST 工号唯一性冲突响应

当新增工号已经存在，包括该工号所属员工已被软删除时：

```http
HTTP/1.1 409 Conflict
Content-Type: application/json

{"detail":"工号已存在"}
```

后端通过数据库唯一约束捕获冲突，执行：

```python
raise HTTPException(status_code=409, detail="工号已存在")
```

FastAPI 默认将其转换为上述 JSON 响应。PUT 修改工号发生冲突时采用相同状态码和响应体。

前端不关闭表单，并将错误定位至工号字段：

```tsx
if (error instanceof ApiError && error.status === 409) {
  form.setFields([{ name: "emp_no", errors: ["工号已存在"] }]);
}
```

---

## 2. 项目结构

```text
employee-directory/
├── backend/
│   ├── schema.sql
│   └── main.py
└── frontend/
    ├── index.html                  # Vite 模板生成
    ├── package.json                # Vite 模板生成
    ├── vite.config.ts
    ├── playwright.config.ts
    ├── src/
    │   ├── main.tsx
    │   └── App.tsx
    └── tests/
        └── employees.spec.ts
```

## 3. 数据库：`backend/schema.sql`

保留工号全局唯一约束。软删除不删除物理记录，也不释放工号。

```sql
CREATE TABLE IF NOT EXISTS employees (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    emp_no      TEXT NOT NULL UNIQUE CHECK (length(trim(emp_no)) > 0),
    name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
    department  TEXT NOT NULL CHECK (length(trim(department)) > 0),
    email       TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('在职', '离职')),
    is_deleted  INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_employees_active
ON employees(is_deleted, id);
```

## 4. 后端：`backend/main.py`

建议 Python 3.11+、Pydantic 2.x。数据库唯一约束是最终冲突判断依据，避免仅“先查询再写入”导致并发下重复工号。

```python
import sqlite3
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, EmailStr, StringConstraints

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "employees.db"


def connect():
    conn = sqlite3.connect(DB_PATH, timeout=10, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


conn = connect()
try:
    with conn:
        conn.executescript((ROOT / "schema.sql").read_text(encoding="utf-8"))
finally:
    conn.close()

app = FastAPI(title="emp-directory")


def database():
    conn = connect()
    try:
        with conn:
            yield conn
    finally:
        conn.close()


DB = Annotated[sqlite3.Connection, Depends(database)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class EmployeeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Text
    emp_no: Text
    department: Text
    email: EmailStr
    status: Literal["在职", "离职"]


def active(conn, employee_id):
    row = conn.execute(
        "SELECT * FROM employees WHERE id=? AND is_deleted=0",
        (employee_id,),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "员工不存在")
    return dict(row)


def write(conn, sql, params):
    try:
        return conn.execute(sql, params)
    except sqlite3.IntegrityError as exc:
        if exc.sqlite_errorcode == sqlite3.SQLITE_CONSTRAINT_UNIQUE:
            # FastAPI 默认响应：
            # HTTP 409，JSON {"detail": "工号已存在"}
            raise HTTPException(
                status_code=409,
                detail="工号已存在",
            ) from exc
        raise


@app.get("/api/employees")
def list_employees(
    conn: DB,
    q: str = "",
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
):
    q = q.strip()
    where = """is_deleted=0 AND
        (instr(lower(name), lower(?)) > 0
         OR instr(lower(emp_no), lower(?)) > 0)"""
    # 同一读事务内统计和分页，保证 total 与 items 使用同一快照。
    conn.execute("BEGIN")
    total = conn.execute(
        f"SELECT count(*) FROM employees WHERE {where}", (q, q)
    ).fetchone()[0]
    rows = conn.execute(
        f"""SELECT * FROM employees WHERE {where}
            ORDER BY id DESC LIMIT ? OFFSET ?""",
        (q, q, page_size, (page - 1) * page_size),
    ).fetchall()
    return {
        "items": [dict(row) for row in rows],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@app.post("/api/employees", status_code=201)
def create_employee(body: EmployeeIn, conn: DB):
    cursor = write(
        conn,
        """INSERT INTO employees(name, emp_no, department, email, status)
           VALUES (?, ?, ?, ?, ?)""",
        (body.name, body.emp_no, body.department, str(body.email), body.status),
    )
    return active(conn, cursor.lastrowid)


@app.put("/api/employees/{employee_id}")
def update_employee(employee_id: int, body: EmployeeIn, conn: DB):
    conn.execute("BEGIN IMMEDIATE")
    active(conn, employee_id)
    write(
        conn,
        """UPDATE employees
           SET name=?, emp_no=?, department=?, email=?, status=?,
               updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id=? AND is_deleted=0""",
        (
            body.name, body.emp_no, body.department,
            str(body.email), body.status, employee_id,
        ),
    )
    return active(conn, employee_id)


@app.delete("/api/employees/{employee_id}", status_code=204)
def delete_employee(employee_id: int, conn: DB):
    cursor = conn.execute(
        """UPDATE employees
           SET is_deleted=1,
               updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id=? AND is_deleted=0""",
        (employee_id,),
    )
    if cursor.rowcount == 0:
        raise HTTPException(404, "员工不存在")
    return Response(status_code=204)
```

---

## 5. React + Ant Design 页面

### 5.1 初始化与开发代理

在项目根目录执行：

```bash
npm create vite@latest frontend -- --template react-ts
cd frontend
npm install
npm install antd@^5
npm install -D @playwright/test
npx playwright install chromium
```

使用 Vite 同源代理，无须为后端添加 CORS。Node.js 版本应满足所安装 Vite 的要求。

`frontend/vite.config.ts`：

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
    },
  },
});
```

### 5.2 入口：`frontend/src/main.tsx`

```tsx
import React from "react";
import ReactDOM from "react-dom/client";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import "antd/dist/reset.css";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConfigProvider locale={zhCN}>
      <AntApp>
        <App />
      </AntApp>
    </ConfigProvider>
  </React.StrictMode>,
);
```

### 5.3 核心页面：`frontend/src/App.tsx`

实现要点：

- 搜索停止输入 300ms 后更新关键词，同时重置到第一页。
- 使用 `AbortController`，防止旧列表响应覆盖新结果。
- 新增、编辑共用表单；`409` 定位至工号字段。
- 删除使用完整的 `Popconfirm` 二次确认，仅在 `onConfirm` 中发送 DELETE。
- 保存、删除使用同步锁防重复提交。
- 删除末页最后一条时自动回退一页。

```tsx
import { useEffect, useRef, useState } from "react";
import {
  App as AntApp,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import type { TableColumnsType } from "antd";

type EmployeeInput = {
  name: string;
  emp_no: string;
  department: string;
  email: string;
  status: "在职" | "离职";
};

type Employee = EmployeeInput & {
  id: number;
  is_deleted: 0 | 1;
  created_at: string;
  updated_at: string;
};

type EmployeePage = {
  items: Employee[];
  total: number;
  page: number;
  page_size: number;
};

class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function api<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(
      response.status,
      typeof body?.detail === "string"
        ? body.detail
        : `请求失败（${response.status}）`,
    );
  }

  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "网络异常，请重试";

const requiredText = [
  { required: true, whitespace: true, message: "请输入非空内容" },
];

export default function App() {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<EmployeeInput>();

  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState({
    q: "",
    page: 1,
    page_size: 20,
  });
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<EmployeePage>({
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
  });
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Employee | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const saveLock = useRef(false);
  const deleteLock = useRef(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const q = keyword.trim();
      setQuery((previous) =>
        previous.q === q ? previous : { ...previous, q, page: 1 },
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      q: query.q,
      page: String(query.page),
      page_size: String(query.page_size),
    });

    setLoading(true);
    api<EmployeePage>(`/employees?${params}`, {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          void message.error(errorText(error));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [query, revision, message]);

  function openEditor(employee?: Employee) {
    setEditing(employee ?? null);
    form.resetFields();
    form.setFieldsValue(
      employee
        ? {
            name: employee.name,
            emp_no: employee.emp_no,
            department: employee.department,
            email: employee.email,
            status: employee.status,
          }
        : { status: "在职" },
    );
    setOpen(true);
  }

  async function save(values: EmployeeInput) {
    if (saveLock.current) return;
    saveLock.current = true;
    setSaving(true);

    const body: EmployeeInput = {
      name: values.name.trim(),
      emp_no: values.emp_no.trim(),
      department: values.department.trim(),
      email: values.email.trim(),
      status: values.status,
    };

    try {
      await api<Employee>(
        editing ? `/employees/${editing.id}` : "/employees",
        {
          method: editing ? "PUT" : "POST",
          body: JSON.stringify(body),
        },
      );
      void message.success(editing ? "编辑成功" : "新增成功");
      setOpen(false);
      setRevision((value) => value + 1);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        form.setFields([
          { name: "emp_no", errors: ["工号已存在"] },
        ]);
      } else {
        void message.error(errorText(error));
      }
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  // 完整删除处理：同步加锁、请求、反馈、分页回退、解锁。
  async function remove(employee: Employee) {
    if (deleteLock.current) return;
    deleteLock.current = true;
    setDeletingId(employee.id);

    try {
      await api<void>(`/employees/${employee.id}`, {
        method: "DELETE",
      });
      void message.success("删除成功");

      if (data.items.length === 1 && query.page > 1) {
        setQuery((previous) => ({
          ...previous,
          page: previous.page - 1,
        }));
      } else {
        setRevision((value) => value + 1);
      }
    } catch (error) {
      void message.error(errorText(error));
    } finally {
      deleteLock.current = false;
      setDeletingId(null);
    }
  }

  const columns: TableColumnsType<Employee> = [
    { title: "姓名", dataIndex: "name" },
    { title: "工号", dataIndex: "emp_no" },
    { title: "部门", dataIndex: "department" },
    { title: "邮箱", dataIndex: "email" },
    {
      title: "状态",
      dataIndex: "status",
      render: (status: Employee["status"]) => (
        <Tag color={status === "在职" ? "green" : "default"}>
          {status}
        </Tag>
      ),
    },
    {
      title: "操作",
      key: "actions",
      render: (_, employee) => (
        <Space>
          <Button type="link" onClick={() => openEditor(employee)}>
            编辑
          </Button>

          {/* 完整二次确认：点击“删除”只打开提示，不发送请求。 */}
          <Popconfirm
            title="确认删除该员工？"
            description="删除后将不再出现在通讯录中。"
            okText="确认删除"
            cancelText="取消"
            disabled={deletingId !== null}
            onCancel={() => {
              // 取消仅关闭确认框，不调用 DELETE。
            }}
            onConfirm={() => remove(employee)}
          >
            <Button
              type="link"
              danger
              disabled={deletingId !== null}
              loading={deletingId === employee.id}
            >
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <main style={{ maxWidth: 1200, margin: "32px auto", padding: 16 }}>
      <Typography.Title level={2}>员工通讯录</Typography.Title>

      <Space style={{ marginBottom: 16 }} wrap>
        <Input
          aria-label="搜索员工"
          placeholder="按姓名或工号搜索"
          allowClear
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          style={{ width: 300 }}
        />
        <Button type="primary" onClick={() => openEditor()}>
          新增员工
        </Button>
      </Space>

      <Table<Employee>
        rowKey="id"
        columns={columns}
        dataSource={data.items}
        loading={loading}
        scroll={{ x: 800 }}
        pagination={{
          current: query.page,
          pageSize: query.page_size,
          total: data.total,
          showSizeChanger: true,
          pageSizeOptions: [10, 20, 50, 100],
          showTotal: (total) => `共 ${total} 条`,
          onChange: (page, pageSize) =>
            setQuery((previous) => ({
              ...previous,
              page: pageSize !== previous.page_size ? 1 : page,
              page_size: pageSize,
            })),
        }}
      />

      <Modal
        title={editing ? "编辑员工" : "新增员工"}
        open={open}
        okText="保存"
        cancelText="取消"
        confirmLoading={saving}
        cancelButtonProps={{ disabled: saving }}
        closable={!saving}
        maskClosable={!saving}
        keyboard={!saving}
        onCancel={() => {
          if (!saving) setOpen(false);
        }}
        onOk={() => form.submit()}
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={save}
          disabled={saving}
          onValuesChange={(changed) => {
            if ("emp_no" in changed) {
              form.setFields([{ name: "emp_no", errors: [] }]);
            }
          }}
        >
          <Form.Item name="name" label="姓名" rules={requiredText}>
            <Input />
          </Form.Item>
          <Form.Item name="emp_no" label="工号" rules={requiredText}>
            <Input />
          </Form.Item>
          <Form.Item name="department" label="部门" rules={requiredText}>
            <Input />
          </Form.Item>
          <Form.Item
            name="email"
            label="邮箱"
            rules={[
              { required: true, message: "请输入邮箱" },
              { type: "email", message: "邮箱格式不正确" },
            ]}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="status"
            label="状态"
            rules={[{ required: true, message: "请选择状态" }]}
          >
            <Select
              options={[
                { label: "在职", value: "在职" },
                { label: "离职", value: "离职" },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>
    </main>
  );
}
```

### 5.4 删除交互验收说明

上述操作列已经包含完整的 `Popconfirm` 片段，与 `remove` 函数配套使用，无须额外拼接逻辑。

1. 点击行内“删除”：只展示确认框。
2. 点击“取消”：关闭确认框，DELETE 请求数不变。
3. 点击“确认删除”：调用 `remove(employee)`；返回的 Promise 由 `Popconfirm` 等待。
4. 删除期间：禁用其他删除入口，并通过同步锁阻止重复请求。
5. 成功：显示“删除成功”并刷新列表；末页仅剩一条时回退一页。
6. 失败：提示服务端错误或网络错误，不主动移除本地行，最后释放删除锁。

---

## 6. 五条可执行冒烟测试

测试访问真实页面和后端，不使用接口 Mock。每条测试使用随机工号，结束后软删除创建的数据。建议在独立验收数据库运行。

### 6.1 可测试验收用例

| 编号 | 用例 | 操作 | 通过标准 |
|---|---|---|---|
| 1 | 新增及表单校验 | 空表单保存；输入非法邮箱保存；填写合法内容保存 | 必填、邮箱提示可见；合法提交返回 `201`；列表和接口查询均能找到员工 |
| 2 | 300ms 防抖及分页搜索 | 连续修改搜索词；检查 299ms/300ms 请求；按姓名、工号查询并翻页 | 防抖前不发查询；最终关键词仅发一次；分页无重复；新关键词请求页码为 `1` |
| 3 | 编辑持久化 | 打开编辑，修改姓名、部门和状态后保存 | 回填正确；PUT 返回 `200`；页面与接口均展示修改结果 |
| 4 | 新增、编辑工号冲突 | 新增使用已有工号；编辑另一员工为已有工号 | 两次均返回 `409` 和 `{"detail":"工号已存在"}`；工号字段显示错误；表单不关闭 |
| 5 | 删除二次确认及软删除 | 先取消，再确认删除；重复删除、编辑及复用工号 | 取消不发 DELETE；确认返回 `204`；列表不可见；重复删除、编辑为 `404`；复用工号为 `409` |

### 6.2 配置：`frontend/playwright.config.ts`

```ts
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:5173",
    browserName: "chromium",
    trace: "retain-on-failure",
  },
});
```

### 6.3 测试：`frontend/tests/employees.spec.ts`

```ts
import {
  test as base,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { randomUUID } from "node:crypto";

type Input = {
  name: string;
  emp_no: string;
  department: string;
  email: string;
  status: "在职" | "离职";
};

type Employee = Input & { id: number };

type Tools = {
  track: (id: number) => void;
  create: (overrides?: Partial<Input>) => Promise<Employee>;
};

const sample = (): Input => ({
  name: "冒烟员工",
  emp_no: `SMOKE-${randomUUID()}`,
  department: "研发部",
  email: "smoke@example.com",
  status: "在职",
});

const test = base.extend<{ tools: Tools }>({
  tools: async ({ request }, use) => {
    const ids = new Set<number>();
    await use({
      track: (id) => { ids.add(id); },
      create: async (overrides = {}) => {
        const response = await request.post("/api/employees", {
          data: { ...sample(), ...overrides },
        });
        expect(response.status()).toBe(201);
        const employee = await response.json() as Employee;
        ids.add(employee.id);
        return employee;
      },
    });

    for (const id of ids) {
      const response = await request.delete(`/api/employees/${id}`);
      // 测试已删除的员工返回 404，同样视为清理完成。
      expect([204, 404]).toContain(response.status());
    }
  },
});

async function search(page: Page, keyword: string) {
  const pending = page.waitForResponse((res) => {
    const url = new URL(res.url());
    return res.request().method() === "GET"
      && url.pathname === "/api/employees"
      && url.searchParams.get("q") === keyword
      && res.status() === 200;
  });
  await page.getByRole("textbox", { name: "搜索员工" }).fill(keyword);
  await pending;
}

async function fillForm(page: Page, value: Input) {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("姓名", { exact: true }).fill(value.name);
  await dialog.getByLabel("工号", { exact: true }).fill(value.emp_no);
  await dialog.getByLabel("部门", { exact: true }).fill(value.department);
  await dialog.getByLabel("邮箱", { exact: true }).fill(value.email);
}

async function query(
  request: APIRequestContext,
  q: string,
  page = 1,
  pageSize = 20,
): Promise<{
  items: Employee[];
  total: number;
  page: number;
  page_size: number;
}> {
  const response = await request.get("/api/employees", {
    params: { q, page, page_size: pageSize },
  });
  expect(response.status()).toBe(200);
  return response.json();
}

test("1. 新增：必填、邮箱校验及成功入库", async ({
  page, request, tools,
}) => {
  const employee = sample();
  await page.goto("/");
  await page.getByRole("button", { name: "新增员工" }).click();
  const dialog = page.getByRole("dialog");

  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog.getByText("请输入非空内容").first()).toBeVisible();

  await fillForm(page, { ...employee, email: "invalid-email" });
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog.getByText("邮箱格式不正确")).toBeVisible();

  await dialog.getByLabel("邮箱", { exact: true }).fill(employee.email);
  const pending = page.waitForResponse(
    (res) => res.request().method() === "POST"
      && new URL(res.url()).pathname === "/api/employees",
  );
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(201);
  const created = await response.json();
  tools.track(created.id);

  await expect(dialog).toBeHidden();
  await search(page, employee.emp_no);
  await expect(page.getByRole("cell", {
    name: employee.emp_no, exact: true,
  })).toBeVisible();

  const result = await query(request, employee.emp_no);
  expect(result.total).toBe(1);
  expect(result.items[0]).toMatchObject({
    ...employee, is_deleted: 0,
  });
});

test("2. 搜索：300ms 防抖、姓名/工号匹配和分页", async ({
  page, request, tools,
}) => {
  const prefix = `SEARCH-${randomUUID()}`;

  // 21 条数据，足够在默认每页 20 条时真实进入第二页。
  const employees: Employee[] = [];
  for (let i = 1; i <= 21; i++) {
    employees.push(await tools.create({
      name: prefix,
      emp_no: `${prefix}-${i}`,
    }));
  }
  const latest = employees[employees.length - 1];

  await page.goto("/");
  await expect(page.getByRole("table")).toBeVisible();

  // 暂停浏览器时钟，精确控制防抖时间，避免依赖真实等待。
  await page.clock.install();
  await page.clock.pauseAt(
    new Date(await page.evaluate(() => Date.now()) + 1000),
  );

  const queries: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    const q = url.searchParams.get("q");
    if (req.method() === "GET"
      && url.pathname === "/api/employees"
      && q?.startsWith(prefix)) {
      queries.push(q);
    }
  });

  const input = page.getByRole("textbox", { name: "搜索员工" });
  await input.fill(`${prefix}-unfinished`);
  await page.clock.runFor(200);
  await input.fill(prefix);
  await page.clock.runFor(299);
  expect(queries).toEqual([]);

  const pending = page.waitForResponse((res) =>
    new URL(res.url()).searchParams.get("q") === prefix
      && res.status() === 200,
  );
  await page.clock.runFor(1);
  await pending;
  expect(queries).toEqual([prefix]);

  // 后续普通交互恢复真实时钟。
  await page.clock.resume();
  await expect(page.getByText("共 21 条", { exact: true })).toBeVisible();

  const first = await query(request, prefix, 1, 20);
  const second = await query(request, prefix, 2, 20);
  expect(first.total).toBe(21);
  expect(first.items).toHaveLength(20);
  expect(second.items).toHaveLength(1);
  expect(first.items[0].id).toBe(latest.id);
  expect(new Set(
    [...first.items, ...second.items].map((item) => item.id),
  ).size).toBe(21);

  // 真实点击第二页，然后更换关键词，核对请求重置到第一页。
  const pageTwo = page.waitForResponse((res) => {
    const url = new URL(res.url());
    return url.pathname === "/api/employees"
      && url.searchParams.get("q") === prefix
      && url.searchParams.get("page") === "2"
      && res.status() === 200;
  });
  await page.locator(".ant-pagination-item-2").click();
  await pageTwo;
  await expect(page.locator(".ant-pagination-item-active"))
    .toHaveText("2");

  const reset = page.waitForResponse((res) => {
    const url = new URL(res.url());
    return url.pathname === "/api/employees"
      && url.searchParams.get("q") === latest.emp_no
      && url.searchParams.get("page") === "1"
      && res.status() === 200;
  });
  await input.fill(latest.emp_no);
  await reset;
  await expect(page.getByText("共 1 条", { exact: true })).toBeVisible();
  await expect(page.getByRole("cell", {
    name: latest.emp_no, exact: true,
  })).toBeVisible();
});

test("3. 编辑：回填表单并持久化姓名、部门和状态", async ({
  page, request, tools,
}) => {
  const employee = await tools.create();
  await page.goto("/");
  await search(page, employee.emp_no);
  await expect(page.getByRole("cell", {
    name: employee.emp_no, exact: true,
  })).toBeVisible();
  await page.getByRole("button", { name: "编辑", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("工号", { exact: true }))
    .toHaveValue(employee.emp_no);
  await dialog.getByLabel("姓名", { exact: true }).fill("已编辑员工");
  await dialog.getByLabel("部门", { exact: true }).fill("产品部");
  await dialog.getByLabel("状态", { exact: true }).click();
  await page.getByRole("option", { name: "离职", exact: true }).click();

  const pending = page.waitForResponse((res) =>
    res.request().method() === "PUT"
      && new URL(res.url()).pathname === `/api/employees/${employee.id}`,
  );
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  expect((await pending).status()).toBe(200);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("cell", {
    name: "已编辑员工", exact: true,
  })).toBeVisible();

  const result = await query(request, employee.emp_no);
  expect(result.items[0]).toMatchObject({
    id: employee.id,
    name: "已编辑员工",
    department: "产品部",
    status: "离职",
  });
});

test("4. 冲突：新增和编辑返回409、准确响应体及字段错误", async ({
  page, request, tools,
}) => {
  const first = await tools.create();
  const second = await tools.create();

  await page.goto("/");
  await page.getByRole("button", { name: "新增员工" }).click();
  await fillForm(page, { ...sample(), emp_no: first.emp_no });

  let pending = page.waitForResponse((res) =>
    res.request().method() === "POST"
      && new URL(res.url()).pathname === "/api/employees",
  );
  await page.getByRole("dialog")
    .getByRole("button", { name: "保存", exact: true }).click();

  let response = await pending;
  expect(response.status()).toBe(409);
  expect(await response.json()).toEqual({ detail: "工号已存在" });

  let dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".ant-form-item")
    .filter({ has: dialog.getByLabel("工号", { exact: true }) })
    .getByText("工号已存在", { exact: true })).toBeVisible();

  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await search(page, second.emp_no);
  await expect(page.getByRole("cell", {
    name: second.emp_no, exact: true,
  })).toBeVisible();
  await page.getByRole("button", { name: "编辑", exact: true }).click();

  dialog = page.getByRole("dialog");
  await dialog.getByLabel("工号", { exact: true }).fill(first.emp_no);
  pending = page.waitForResponse((res) =>
    res.request().method() === "PUT"
      && new URL(res.url()).pathname === `/api/employees/${second.id}`,
  );
  await dialog.getByRole("button", { name: "保存", exact: true }).click();

  response = await pending;
  expect(response.status()).toBe(409);
  expect(await response.json()).toEqual({ detail: "工号已存在" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".ant-form-item")
    .filter({ has: dialog.getByLabel("工号", { exact: true }) })
    .getByText("工号已存在", { exact: true })).toBeVisible();

  // 冲突更新不应改变原员工工号。
  const unchanged = await query(request, second.emp_no);
  expect(unchanged.items[0].id).toBe(second.id);
});

test("5. 删除：取消不发请求，确认后软删除且工号不释放", async ({
  page, request, tools,
}) => {
  const employee = await tools.create();
  await page.goto("/");
  await search(page, employee.emp_no);
  await expect(page.getByRole("cell", {
    name: employee.emp_no, exact: true,
  })).toBeVisible();

  let deleteRequests = 0;
  page.on("request", (req) => {
    if (req.method() === "DELETE") deleteRequests++;
  });

  await page.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByText("确认删除该员工？")).toBeVisible();
  expect(deleteRequests).toBe(0);

  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByText("确认删除该员工？")).toBeHidden();
  expect(deleteRequests).toBe(0);
  await expect(page.getByRole("cell", {
    name: employee.emp_no, exact: true,
  })).toBeVisible();

  await page.getByRole("button", { name: "删除", exact: true }).click();
  const pending = page.waitForResponse((res) =>
    res.request().method() === "DELETE"
      && new URL(res.url()).pathname === `/api/employees/${employee.id}`,
  );
  await page.getByRole("button", {
    name: "确认删除", exact: true,
  }).click();
  const response = await pending;
  expect(response.status()).toBe(204);
  expect(await response.body()).toHaveLength(0);
  expect(deleteRequests).toBe(1);

  await expect(page.getByRole("cell", {
    name: employee.emp_no, exact: true,
  })).toHaveCount(0);
  expect((await query(request, employee.emp_no)).total).toBe(0);

  const repeated = await request.delete(`/api/employees/${employee.id}`);
  expect(repeated.status()).toBe(404);

  const updated = await request.put(`/api/employees/${employee.id}`, {
    data: {
      name: employee.name,
      emp_no: employee.emp_no,
      department: employee.department,
      email: employee.email,
      status: employee.status,
    },
  });
  expect(updated.status()).toBe(404);

  const duplicate = await request.post("/api/employees", {
    data: { ...sample(), emp_no: employee.emp_no },
  });
  expect(duplicate.status()).toBe(409);
  expect(await duplicate.json()).toEqual({ detail: "工号已存在" });
});
```

> 第 5 条验证删除后的外部行为；物理记录保留及 `is_deleted=1` 通过第 7 节只读 SQL 核对。以上为交付测试代码，实际通过结果应以执行报告为准。

---

## 7. 启动与执行验收

### 7.1 终端一：后端

```bash
cd backend
python -m venv .venv

# Linux / macOS
source .venv/bin/activate
# Windows PowerShell：
# .venv\Scripts\Activate.ps1

pip install fastapi uvicorn "pydantic[email]"
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

首次启动自动建库、建表。接口文档：

```text
http://127.0.0.1:8000/docs
```

### 7.2 终端二：前端

```bash
cd frontend
npm run dev -- --host 127.0.0.1
```

页面地址：

```text
http://127.0.0.1:5173
```

### 7.3 终端三：冒烟测试与构建

```bash
cd frontend
npx playwright test
npm run build
```

测试失败时查看报告：

```bash
npx playwright show-report
```

### 7.4 单独核验 POST 冲突响应

在验收数据库使用同一请求体连续提交两次。第一次返回 `201`，第二次返回 `409`；若工号已有记录，两次均返回 `409`。

```bash
curl -i http://127.0.0.1:8000/api/employees \
  -H 'Content-Type: application/json' \
  -d '{"name":"冲突验收员工","emp_no":"ACCEPT-409-001","department":"研发部","email":"accept@example.com","status":"在职"}'
```

重复执行相同命令，预期：

```http
HTTP/1.1 409 Conflict
content-type: application/json

{"detail":"工号已存在"}
```

该手工核验会创建验收记录，应在结束后按首次响应中的 `id` 调用 DELETE 清理。

### 7.5 软删除数据库只读核验

```bash
cd backend
python -c "import sqlite3; c=sqlite3.connect('employees.db'); print(c.execute('SELECT id, emp_no, is_deleted FROM employees WHERE is_deleted=1 ORDER BY id DESC LIMIT 10').fetchall()); c.close()"
```

针对某个已删除工号核验：

```sql
SELECT id, emp_no, is_deleted, created_at, updated_at
FROM employees
WHERE emp_no = '实际验收使用的工号';
```

预期物理记录仍存在，且 `is_deleted=1`。清理采用软删除，因此验收数据库会保留历史测试工号；随机工号可避免重复执行时产生非预期冲突。

---

## 8. 项目经理验收清单

- [ ] SQL 包含完整字段、工号唯一约束、状态约束和软删除标记。
- [ ] 前后端业务字段及分页结构一致。
- [ ] 页面可新增、查询、编辑、删除，姓名/工号均支持搜索。
- [ ] 搜索停止输入 300ms 后提交查询，更换关键词回到第一页。
- [ ] 旧列表响应不会覆盖新查询结果。
- [ ] POST 重复工号返回 `409`，响应体为 `{"detail":"工号已存在"}`。
- [ ] PUT 修改为重复工号同样返回上述 `409` 响应。
- [ ] 前端工号字段下显示“工号已存在”，冲突时表单不关闭。
- [ ] 删除必须经过 `Popconfirm` 二次确认，点击取消不发送 DELETE。
- [ ] 删除期间防重复提交，成功后刷新列表，末页最后一条删除后回退。
- [ ] 删除记录仍保留在数据库且 `is_deleted=1`，列表不展示。
- [ ] 已删除员工不可编辑、不可重复删除，工号不可复用。
- [ ] 5 条冒烟测试通过，`npm run build` 成功，并留存实际执行结果。

**交付边界：**本方案为单机 SQLite、无鉴权的 CRUD 基线。生产部署应使用同源反向代理转发 `/api`，并补充认证授权、审计、备份和 HTTPS；不要将开发服务直接暴露到公网。