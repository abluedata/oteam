import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  createWorkspaceAppsApi,
  type AppRecord,
  type AppOperation,
} from "../../api/modules/workspaceApps";
import { ApiResponseError } from "../../api/responseError";
import zh from "../../locales/zh.json";
import en from "../../locales/en.json";
import BusinessBoard from "./BusinessBoard";
import { boardHtml, defaultBoard } from "./boardSpec";

vi.unmock("react-i18next");
const i18n = createInstance();
beforeAll(async () => {
  await i18n.init({
    lng: "zh",
    resources: { zh: { translation: zh }, en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const item = (id = "1", title = "一号标段", owner = "陈华"): AppRecord => ({
  id,
  revision: 1,
  updated_at: 0,
  data: { title, owner, due: "2030-11-02", done: false },
});
const click = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const advance = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function setup(rows = [item()]) {
  vi.useFakeTimers();
  const api = createWorkspaceAppsApi(vi.fn(), "");
  const state = {
    writable: true,
    data: new Map<string, AppRecord[]>([["contracts", rows]]),
    failure: undefined as Error | undefined,
    failedTable: "",
    sync: null as { status: string; last_run: number } | null,
    reject: undefined as Error | undefined,
  };
  const writes: AppOperation[] = [];
  const runtime = vi
    .spyOn(api, "runtime")
    .mockImplementation(async (_id, _version, action) => {
      const base = {
        writable: state.writable,
        agent: false,
        rows: [] as AppRecord[],
      };
      const data = state.data.get(action.table) ?? [];
      if (
        state.failure &&
        (!state.failedTable || state.failedTable === action.table)
      )
        throw state.failure;
      if (action.op === "changes") {
        const stamps = Object.fromEntries(
          [...state.data]
            .filter(([, v]) => v.length)
            .map(([k, v]) => [
              k,
              JSON.stringify(v.map((r) => [r.id, r.revision])),
            ]),
        );
        const tables = Object.fromEntries(
          [...state.data].filter(
            ([k, v]) =>
              v.length &&
              action.known?.[k] !== stamps[k] &&
              !(state.failure && state.failedTable === k),
          ),
        );
        return { ...base, changes: { stamps, tables, sync: state.sync } };
      }
      writes.push(action);
      if (state.reject) throw state.reject;
      if (action.op === "update" || action.op === "insert") {
        const row =
          action.op === "update"
            ? {
                ...item(action.id),
                data: action.data,
                revision: action.revision + 1,
              }
            : { ...item("new"), data: action.data };
        state.data.set(action.table, [
          row,
          ...data.filter((r) => r.id !== row.id),
        ]);
        return { ...base, rows: [row] };
      }
      return base;
    });
  const onDirty = vi.fn();
  const ask = vi.fn().mockResolvedValue("先核查送货记录");
  const page = {
    title: "工期",
    template: "tracker" as const,
    version: 1,
    html: boardHtml(defaultBoard("工期", i18n.t)),
  };
  render(
    <I18nextProvider i18n={i18n}>
      <BusinessBoard
        api={api}
        id="a"
        page={page}
        timezone="Asia/Shanghai"
        active
        onDirty={onDirty}
        ask={ask}
      />
    </I18nextProvider>,
  );
  await advance();
  return { state, runtime, writes, onDirty, ask };
}

it("preserves a draft across temporary outages, retries, then drops revoked data", async () => {
  const { state, onDirty } = await setup();
  click("新增记录");
  fill("合同名称", "未提交的仓储服务");
  fill("到期日", "2030-12-31");
  expect(onDirty).toHaveBeenLastCalledWith(true);
  state.failure = new ApiResponseError(503, null, null);
  await advance(10000);
  expect(screen.getByText("一号标段")).toBeInTheDocument();
  expect(screen.getByLabelText("合同名称")).toHaveValue("未提交的仓储服务");
  expect(screen.getByRole("button", { name: "保存记录" })).toBeDisabled();
  expect(screen.getAllByText(/自动重试/).length).toBeGreaterThan(0);
  state.failure = undefined;
  await advance(10000);
  expect(screen.getByRole("button", { name: "保存记录" })).toBeEnabled();
  expect(screen.getByLabelText("合同名称")).toHaveValue("未提交的仓储服务");
  state.failure = new ApiResponseError(404, null, null);
  await advance(10000);
  expect(screen.queryByText("一号标段")).toBeNull();
  expect(screen.queryByLabelText("合同名称")).toBeNull();
  expect(onDirty).toHaveBeenLastCalledWith(false);
});

it("does not silently report partial totals on a feed failure", async () => {
  const { state } = await setup();
  state.data.set("events", [item("evt", "新到货")]);
  await advance(10000);
  expect(screen.getByText("新到货")).toBeVisible();
  state.data.set("events", [item("evt2", "待签收")]);
  state.data.set("contracts", []);
  state.failedTable = "events";
  state.failure = new TypeError("network unavailable");
  await advance(10000);
  expect(screen.getByRole("alert")).toHaveTextContent("自动重试");
  expect(screen.getByText("一号标段")).toBeVisible();
  expect(screen.getByText("新到货")).toBeVisible();
  state.failure = undefined;
  click("重试");
  await advance();
  expect(screen.getByText("待签收")).toBeVisible();
  expect(screen.queryByText("一号标段")).toBeNull();
});

it("lets a member review a conflict and apply only their edits to the latest version", async () => {
  const { state, writes } = await setup();
  click("编辑记录");
  fill("负责人", "李娟");
  state.data.set("contracts", [
    {
      ...item("1", "二号标段", "赵俊"),
      revision: 2,
      data: { ...item("1", "二号标段", "赵俊").data, done: true, amount: 125 },
    },
  ]);
  state.reject = new ApiResponseError(
    409,
    { code: "WORKSPACE_APP_CHANGED" },
    null,
  );
  click("保存记录");
  await advance();
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/赵俊/)).toBeVisible();
  expect(dialog.getByLabelText("负责人")).toHaveValue("李娟");
  expect(writes).toHaveLength(1);
  state.reject = undefined;
  click("保存我的修改");
  await advance();
  expect(writes[1]).toMatchObject({
    op: "update",
    revision: 2,
    data: { title: "二号标段", owner: "李娟", amount: 125, done: true },
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("requires an explicit new entry if another member has removed the edited row", async () => {
  const { state, writes } = await setup();
  click("编辑记录");
  fill("合同名称", "补签合同");
  state.data.set("contracts", []);
  await advance(10000);
  expect(screen.getByText(/已被删除/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "保存记录" })).toBeNull();
  expect(writes).toEqual([]);
  click("另存为新记录");
  await advance();
  expect(writes[0]).toMatchObject({
    op: "insert",
    data: { title: "补签合同" },
  });
});

it("reuses the attempt id after an uncertain insert and exits a filter that would hide the result", async () => {
  const { state, writes } = await setup();
  click(/已完成/);
  click("新增记录");
  fill("合同名称", "北区外包");
  fill("到期日", "2030-12-31");
  state.reject = new TypeError("Failed to fetch");
  click("保存记录");
  await advance();
  expect(screen.getByRole("alert")).toHaveTextContent(/重试/);
  state.reject = undefined;
  click("保存记录");
  await advance();
  expect(writes[1]).toEqual({ ...writes[0], recover_only: true });
  expect(writes[1]).toMatchObject({
    request_id: expect.stringMatching(/^[a-f0-9]{32}$/),
  });
  expect(screen.getByText("北区外包")).toBeVisible();
});

it("limits the visible rows, searches the whole dataset and rechecks only stamps when unchanged", async () => {
  const { runtime } = await setup(
    Array.from({ length: 230 }, (_, i) => item(String(i), "交付 " + i)),
  );
  expect(runtime).toHaveBeenCalledTimes(1);
  expect(runtime.mock.calls[0][2]).toEqual({
    op: "changes",
    table: "contracts",
    known: { contracts: "", source: "", events: "" },
  });
  expect(screen.getAllByRole("article")).toHaveLength(20);
  runtime.mockClear();
  await advance(10000);
  expect(runtime).toHaveBeenCalledTimes(1);
  expect(runtime.mock.calls[0][2]).toMatchObject({
    op: "changes",
    known: { contracts: expect.stringMatching(/^\[/), source: "", events: "" },
  });
  click("下一页");
  expect(screen.queryByText("交付 0")).toBeNull();
  fill("搜索名称或负责人", "交付 229");
  expect(screen.getByText("交付 229")).toBeVisible();
  expect(screen.getAllByRole("article")).toHaveLength(1);
});

it("discards an emptied table and keeps rows from the other unchanged tables", async () => {
  const { runtime, state } = await setup();
  state.data.set("events", [item("delivery", "交接事件")]);
  await advance(10000);
  expect(screen.getByText("交接事件")).toBeVisible();
  state.data.set("contracts", []);
  await advance(10000);
  expect(screen.queryByText("一号标段")).toBeNull();
  expect(screen.getByText("交接事件")).toBeVisible();
  state.data.clear();
  await advance(10000);
  expect(screen.queryByText("交接事件")).toBeNull();
  expect(screen.getByText("还没有记录")).toBeVisible();
  expect(runtime).toHaveBeenCalledTimes(4);
});

it("previews tab-separated rows, explains invalid dates and ignores duplicate entries", async () => {
  const { writes, onDirty } = await setup();
  click("粘贴表格");
  const header = "合同名称\t负责人\t到期日\t状态\r\n";
  const source =
    "一号标段\t陈华\t2030/11/2\t已完成\r\n二号标段\t\t2030-02-29\t待处理";
  fill("表格内容", header + source);
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("alert")).toHaveTextContent(/第 3 行.*日期/);
  expect(dialog.getByRole("button", { name: /确认导入/ })).toBeDisabled();
  expect(writes).toHaveLength(0);
  expect(onDirty).toHaveBeenLastCalledWith(true);
  fill(
    "表格内容",
    header +
      source.replace("2030-02", "2032-02") +
      "\n三号标段\t曹雨\t2030/3/8\t已完成",
  );
  expect(dialog.getByText(/跳过 1 条/)).toBeVisible();
  expect(writes).toHaveLength(0);
  click("确认导入 2 条");
  await advance();
  expect(writes).toEqual([
    {
      op: "import",
      table: "contracts",
      stamp: expect.any(String),
      feed_stamps: { source: "", events: "" },
      records: [
        { title: "二号标段", owner: "", due: "2032-02-29", done: false },
        { title: "三号标段", owner: "曹雨", due: "2030-03-08", done: true },
      ],
    },
  ]);
  expect(onDirty).toHaveBeenLastCalledWith(false);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("retains pasted content when the server rejects a stale preview or the writer is downgraded", async () => {
  const { state, writes } = await setup([]);
  click("粘贴表格");
  const sample = "Delivery\tSam\t2031-01-01";
  fill("表格内容", Array(201).fill(sample).join("\n"));
  expect(screen.getByRole("alert")).toHaveTextContent(/200/);
  fill("表格内容", sample);
  state.reject = new ApiResponseError(409, null, null);
  click("确认导入 1 条");
  await advance();
  expect(screen.getByLabelText("表格内容")).toHaveValue(sample);
  expect(writes).toHaveLength(1);
  state.writable = false;
  await advance(10000);
  expect(screen.getByRole("button", { name: "确认导入 1 条" })).toBeDisabled();
  expect(screen.getByLabelText("表格内容")).toHaveValue(sample);
  expect(screen.getByText(/现在只有查看权限/)).toBeVisible();
});

it("explains incomplete imports and counts a repeated business id only at its latest valid value", async () => {
  const { state } = await setup([]);
  const old = item("old", "更名前");
  const current = item("new", "更名后");
  state.data.set("events", [
    { ...old, data: { ...old.data, id: "E-1" } },
    { ...current, data: { ...current.data, id: "E-1" } },
    { ...item("bad"), data: { title: "缺少日期" } },
  ]);
  await advance(10000);
  expect(screen.getByText("更名后")).toBeVisible();
  expect(screen.queryByText("更名前")).toBeNull();
  expect(screen.getByText(/1 条.*未计入/)).toBeVisible();
  expect(screen.getByText(/1 条.*重复/)).toBeVisible();
  expect(screen.getByRole("button", { name: /全部\s*1/ })).toBeVisible();
  state.sync = { status: "failed", last_run: 2000000000 };
  await advance(10000);
  expect(screen.getByText(/同步失败.*不含数据源记录/)).toBeVisible();
  state.data.set("source", [
    { ...item("x", "旧快照"), updated_at: 1900000000 },
  ]);
  await advance(10000);
  expect(screen.getByText(/同步失败.*仍显示/)).toBeVisible();
  state.sync = { status: "ok", last_run: 2000000100 };
  await advance(10000);
  expect(screen.queryByText(/同步失败/)).toBeNull();
  expect(screen.getByText(/数据更新于/)).toBeVisible();
});

it("surfaces full capacity before the user fills a form and keeps existing records editable", async () => {
  await setup(
    Array.from({ length: 1000 }, (_, index) =>
      item(String(index), "合同 " + index),
    ),
  );
  expect(screen.getByText(/已达.*1,000 条/)).toBeVisible();
  expect(screen.getByRole("button", { name: "新增记录" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "粘贴表格" })).toBeDisabled();
  expect(screen.getAllByRole("button", { name: "编辑记录" })[0]).toBeEnabled();
});

it("discards a late successful read after a newer access denial", async () => {
  const { runtime, state } = await setup();
  type Reply = Awaited<ReturnType<typeof runtime>>;
  let complete!: (reply: Reply) => void;
  runtime.mockImplementationOnce(
    () =>
      new Promise<Reply>((resolve) => {
        complete = resolve;
      }),
  );
  await advance(10000);
  state.failure = new ApiResponseError(404, null, null);
  fireEvent(window, new Event("online"));
  await advance();
  expect(screen.queryByText("一号标段")).toBeNull();
  complete({
    agent: false,
    writable: true,
    rows: [],
    changes: { stamps: { contracts: JSON.stringify([["1", 1]]) }, sync: null },
  });
  await advance();
  expect(screen.queryByText("一号标段")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("无法访问");
});

it("shows a communication failure while saving a merged row without dropping either value", async () => {
  const { state } = await setup();
  click("编辑记录");
  fill("负责人", "修改人");
  state.data.set("contracts", [{ ...item("1", "远端标题"), revision: 2 }]);
  await advance(10000);
  state.reject = new TypeError("Failed to fetch");
  click("保存我的修改");
  await advance();
  expect(screen.getByText(/暂时无法确认结果/)).toBeVisible();
  expect(screen.getByLabelText("负责人")).toHaveValue("修改人");
  expect(screen.getByLabelText("合同名称")).toHaveValue("远端标题");
});

it("requires a fresh preview if an edit swaps the row to import without changing the count", async () => {
  const { state, writes } = await setup();
  click("粘贴表格");
  const content = "一号标段\t陈华\t2030-11-02\n二号标段\t陈华\t2030-11-02";
  fill("表格内容", content);
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("table")).toHaveTextContent("二号标段");
  await advance(10000);
  expect(dialog.getByRole("button", { name: "确认导入 1 条" })).toBeEnabled();
  state.data.set("contracts", [{ ...item("1", "二号标段"), revision: 2 }]);
  await advance(10000);
  expect(dialog.getByRole("button", { name: "确认导入 1 条" })).toBeDisabled();
  fireEvent.submit(screen.getByLabelText("表格内容").closest("form")!);
  expect(writes).toHaveLength(0);
  expect(dialog.getByLabelText("表格内容")).toHaveValue(content);
  expect(dialog.getByRole("alert")).toHaveTextContent(/清单已变化/);
  click("重新预览");
  expect(dialog.getByRole("table")).toHaveTextContent("一号标段");
  click("确认导入 1 条");
  await advance();
  expect(writes).toEqual([
    expect.objectContaining({ op: "import", records: [item().data] }),
  ]);
});

it("does not quietly add a formerly skipped event to the pasted batch", async () => {
  const { state, writes } = await setup([]);
  state.data.set("events", [item("event")]);
  await advance(10000);
  click("粘贴表格");
  const content = "一号标段\t陈华\t2030-11-02\n二号标段\t陈华\t2030-11-02";
  fill("表格内容", content);
  expect(screen.getByRole("button", { name: "确认导入 1 条" })).toBeEnabled();
  state.data.set("events", []);
  await advance(10000);
  expect(screen.getByRole("button", { name: /确认导入/ })).toBeDisabled();
  expect(writes).toHaveLength(0);
  click("重新预览");
  expect(screen.getByRole("button", { name: "确认导入 2 条" })).toBeEnabled();
});
