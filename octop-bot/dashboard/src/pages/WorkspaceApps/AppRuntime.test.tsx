import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { MessageChannel } from "node:worker_threads";
import { JSDOM } from "jsdom";
import { createWorkspaceAppsApi } from "../../api/modules/workspaceApps";
import zh from "../../locales/zh.json";
import en from "../../locales/en.json";
import { starterHtml, templates } from "./templates";
import { AppFrame, appDocument } from "./AppFrame";
import { WorkspaceAppsHost } from "./WorkspaceAppsHost";

vi.unmock("react-i18next");
const i18n = createInstance();
beforeAll(async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  await i18n.init({
    lng: "zh",
    resources: { zh: { translation: zh }, en: { translation: en } },
    interpolation: { escapeValue: false },
  });
});
afterEach(() => vi.restoreAllMocks());
const draft = {
  title: "履约跟踪",
  template: "tracker" as const,
  audience: "internal" as const,
  brief: "测试",
};
const app = {
  ...draft,
  id: "app_test",
  author: "A",
  mine: true,
  file: "apps/test/index.html",
  workspace_id: "apps",
  version: 1,
  pending_version: 0,
  paused: false,
  created_at: 0,
  updated_at: 0,
};
const emptyBoard = {
  rows: [],
  writable: true,
  agent: false,
  changes: { stamps: {}, tables: {}, sync: null },
};
function apiForTest() {
  const api = createWorkspaceAppsApi(
    vi.fn().mockRejectedValue(new Error("unhandled")),
    "",
  );
  vi.spyOn(api, "list").mockResolvedValue({
    apps: [app],
    admin: true,
    can_create: true,
    pins: [],
    settings: { defaults: [], who_creates: "members" },
    customized: false,
    timezone: "Asia/Shanghai",
  });
  vi.spyOn(api, "page").mockImplementation(async (_, version) => ({
    ...app,
    version: version ?? 1,
    html: starterHtml(draft, i18n.t, "zh"),
  }));
  return api;
}
it("opens the automatically requested draft even when the Sessions callback changes mid-request", async () => {
  const api = apiForTest();
  vi.spyOn(api, "runtime").mockResolvedValue(emptyBoard);
  const req = { id: app.id, key: 7 };
  const host = () => (
    <I18nextProvider i18n={i18n}>
      <WorkspaceAppsHost
        api={api}
        visible
        narrow={false}
        draftPreviewRequest={req}
        open={false}
        setOpen={() => {}}
        onCompose={vi.fn()}
      />
    </I18nextProvider>
  );
  const { rerender } = render(host());
  rerender(host());
  expect(
    await screen.findByRole("complementary", {
      name: zh.workspaceApps.preview,
    }),
  ).toBeVisible();
  expect(
    await screen.findByRole("heading", { name: draft.title }),
  ).toBeVisible();
  expect(api.page).toHaveBeenCalledWith(app.id, 0);
});
it("waits for the sandbox to paint before exposing controls, including a replacement document", () => {
  const frames = new Map<number, FrameRequestCallback>();
  let serial = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((fn) => {
    frames.set(++serial, fn);
    return serial;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  const paint = (time: number) =>
    act(() => {
      for (const [id, fn] of Array.from(frames)) {
        frames.delete(id);
        fn(time);
      }
    });
  const preview = (html: string) => (
    <I18nextProvider i18n={i18n}>
      <AppFrame page={{ ...app, html }} />
    </I18nextProvider>
  );
  const { rerender, unmount } = render(preview("<button>导入</button>"));
  expect(screen.getByRole("status")).toHaveTextContent("正在加载");
  const frame = screen.getByTitle(app.title);
  fireEvent.load(frame);
  paint(500);
  paint(516);
  paint(615);
  expect(screen.getByRole("status")).toBeVisible();
  expect(frame).toHaveAttribute("tabindex", "-1");
  paint(630);
  expect(screen.queryByRole("status")).toBeNull();
  expect(frame).not.toHaveAttribute("tabindex");
  expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  rerender(preview("<button>更新</button>"));
  expect(screen.getByRole("status")).toBeVisible();
  fireEvent.load(screen.getByTitle(app.title));
  paint(700);
  paint(716);
  unmount();
  expect(frames.size).toBe(0);
});

it("warns when a click lands on the outer frame without replaying it into the app", () => {
  vi.useFakeTimers();
  try {
    const preview = (html: string) => (
      <I18nextProvider i18n={i18n}>
        <AppFrame page={{ ...app, html }} />
      </I18nextProvider>
    );
    const { rerender, unmount } = render(preview("<button>保存</button>"));
    const frame = screen.getByTitle(app.title) as HTMLIFrameElement;
    const send = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(frame);
    expect(screen.getByRole("status")).toHaveTextContent("点击未送达应用");
    act(() => vi.advanceTimersByTime(6000));
    expect(screen.queryByRole("status")).toBeNull();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(frame);
    rerender(preview("<button>签收</button>"));
    expect(screen.getByRole("status")).toHaveTextContent("正在加载");
    fireEvent.load(frame);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByRole("status")).toBeNull();
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

it("exposes scoped tools only to the running internal frame", async () => {
  const api = apiForTest();
  const runtime = vi
    .spyOn(api, "runtime")
    .mockResolvedValue({ rows: [], writable: true, agent: false });
  const { connectAppTools } = await import("./appTools");
  let close = () => {};
  const dom = new JSDOM(appDocument("", true), {
    runScripts: "dangerously",
    beforeParse(window) {
      window.MessageChannel =
        MessageChannel as unknown as typeof window.MessageChannel;
      window.postMessage = vi.fn((_data, _origin, ports) => {
        close = connectAppTools(ports[0], api, app.id, 3, vi.fn());
      });
    },
  });
  try {
    const sdk = dom.window.oteam;
    const output = await sdk
      .table("contracts")
      .list({ limit: 5, version: 77, app_id: "foreign" });
    expect(output.rows).toEqual([]);
    expect(runtime).toHaveBeenCalledWith("app_test", 3, {
      op: "list",
      table: "contracts",
      limit: 5,
    });
    await expect(
      sdk.tools.call("http", { url: "https://example.com" }),
    ).rejects.toThrow();
    await expect(
      sdk.table("events").delete({ id: "a".repeat(26), revision: 1 }),
    ).rejects.toThrow();
    expect(runtime).toHaveBeenCalledTimes(1);
    expect(appDocument("", false)).not.toContain("window.oteam");
  } finally {
    close();
    dom.window.close();
  }
});
it("ties guarded personal saves and unsaved edits to the current app document", async () => {
  const api = apiForTest();
  const dirty = vi.fn();
  const original = '{ "n": 1 }';
  vi.spyOn(api, "readData").mockResolvedValue({ content: original });
  const save = vi
    .spyOn(api, "saveData")
    .mockImplementation(async (_, content) => ({ content }));
  const { connectAppTools } = await import("./appTools");
  let close = () => {};
  const dom = new JSDOM(appDocument("", true), {
    runScripts: "dangerously",
    beforeParse(window) {
      window.MessageChannel =
        MessageChannel as unknown as typeof window.MessageChannel;
      window.postMessage = vi.fn((_data, _origin, ports) => {
        close = connectAppTools(ports[0], api, app.id, 1, vi.fn(), dirty);
      });
    },
  });
  try {
    const sdk = dom.window.oteam;
    await expect(sdk.saveIfUnchanged(2)).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
    expect(await sdk.load()).toEqual({ n: 1 });
    expect(api.readData).toHaveBeenCalledWith(app.id, 1);
    sdk.setDirty(true);
    save.mockRejectedValueOnce({ status: 409 });
    expect(await sdk.saveIfUnchanged(2)).toBe(false);
    expect(dirty).toHaveBeenLastCalledWith(true);
    expect(save).toHaveBeenLastCalledWith(app.id, "2", original, 1);
    sdk.setDirty(true, "表格原文");
    save.mockRejectedValueOnce({ status: 503 });
    await expect(sdk.saveIfUnchanged(2)).rejects.toThrow();
    expect(dirty).toHaveBeenLastCalledWith(true, "表格原文");
    expect(await sdk.saveIfUnchanged(2)).toBe(true);
    expect(save).toHaveBeenLastCalledWith(app.id, "2", original, 1);
    sdk.setDirty(false);
    expect(await sdk.saveIfUnchanged(3)).toBe(true);
    expect(dirty).toHaveBeenLastCalledWith(false);
    expect(save).toHaveBeenLastCalledWith(app.id, "3", "2", 1);
    await sdk.save(4);
    expect(save).toHaveBeenLastCalledWith(app.id, "4", undefined, 1);
  } finally {
    close();
    dom.window.close();
  }
});

it("keeps later input during a personal save and blocks overwrite if comparing fails", async () => {
  const first = [["2030-04-20", "2400", "20"]];
  const load = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(first);
  let finish!: (ok: boolean) => void;
  const saveIfUnchanged = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(false);
  const setDirty = vi.fn();
  const dom = new JSDOM(
    starterHtml({ ...draft, template: "revenue" }, i18n.t, "zh"),
    {
      runScripts: "dangerously",
      beforeParse(win) {
        Object.assign(win, { oteam: { load, saveIfUnchanged, setDirty } });
      },
    },
  );
  try {
    const doc = dom.window.document;
    const submit = doc.querySelector<HTMLButtonElement>("#apply")!;
    const field = doc.querySelector<HTMLTextAreaElement>("#source")!;
    const change = (value: string) => {
      field.value = value;
      field.dispatchEvent(new dom.window.Event("input"));
    };
    await waitFor(() => expect(submit.disabled).toBe(false));
    change("2030-04-20,1000,1");
    submit.click();
    const later = "2030-04-20,1200,2";
    change(later);
    finish(true);
    await waitFor(() => expect(submit.disabled).toBe(false));
    expect(field.value).toBe(later);
    expect(setDirty).toHaveBeenLastCalledWith(true, later);
    expect(doc.querySelector("#status")?.textContent).toContain(
      "后续输入尚未保存",
    );
    submit.click();
    const error = doc.querySelector<HTMLElement>("#loadProblem")!;
    await waitFor(() => expect(error.hidden).toBe(false));
    expect(submit.disabled).toBe(true);
    doc.querySelector<HTMLButtonElement>("#retry")!.click();
    await waitFor(() => expect(error.hidden).toBe(true));
    expect(doc.querySelector<HTMLTextAreaElement>("#latest")!.value).toBe(
      first[0].join("\t"),
    );
    expect(field.value).toBe(later);
    expect(submit.disabled).toBe(true);
    doc.querySelector<HTMLButtonElement>("#adopt")!.click();
    expect(field.value).toBe(first[0].join("\t"));
    expect(setDirty).toHaveBeenLastCalledWith(false);
    expect(saveIfUnchanged).toHaveBeenCalledTimes(2);
  } finally {
    dom.window.close();
  }
});

it("renders a controlled tracker and saves an entry using the draft scope", async () => {
  expect(templates.internal).toContain("tracker");
  const api = apiForTest();
  const runtime = vi.spyOn(api, "runtime").mockResolvedValue(emptyBoard);
  render(
    <I18nextProvider i18n={i18n}>
      <WorkspaceAppsHost
        api={api}
        visible
        narrow={false}
        draftPreviewRequest={{ id: app.id, key: 1 }}
        open={false}
        setOpen={() => {}}
        onCompose={vi.fn()}
      />
    </I18nextProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "新增记录" }));
  fireEvent.change(screen.getByLabelText("合同名称"), {
    target: { value: "采购合同" },
  });
  fireEvent.change(screen.getByLabelText("到期日"), {
    target: { value: "2027-01-22" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存记录" }));
  await waitFor(() =>
    expect(runtime).toHaveBeenCalledWith(app.id, 0, {
      table: "contracts",
      op: "insert",
      request_id: expect.stringMatching(/^[a-f0-9]{32}$/),
      data: expect.objectContaining({ title: "采购合同", due: "2027-01-22" }),
    }),
  );
});

it("discards untrusted board properties and rejects unsupported blocks", async () => {
  const { readBoard, boardHtml, renderSpec, defaultBoard } = await import(
    "./boardSpec"
  );
  const spec = defaultBoard("</script><img>", i18n.t);
  const html = boardHtml(spec);
  expect(html).not.toContain("</script><img>");
  expect(readBoard(html)).toEqual(spec);
  expect(readBoard(html.replace("Heading", "Script"))).toBeNull();
  expect(readBoard(html.replace("contracts", "source"))).toBeNull();
  const injected = readBoard(
    html.replace(
      '"type": "Heading"',
      '"type": "Heading", "on": {"click":"send"}',
    ),
  )!;
  expect(renderSpec(injected).elements.item0).not.toHaveProperty("on");
});
it("keeps an existing source secret out of the form and saves account grants", async () => {
  const { AppAccessPanel } = await import("./AppAccessPanel");
  const api = apiForTest();
  const config = {
    revision: 7,
    members: "read" as const,
    readers: [],
    writers: [],
    agent: false,
    ingest: false,
    url: "https://api.example.com",
    interval_minutes: 0,
    has_token: true,
    last_run: 0,
    last_status: "",
  };
  vi.spyOn(api, "access").mockResolvedValue(config);
  const save = vi
    .spyOn(api, "configure")
    .mockResolvedValue({ ...config, revision: 8 });
  render(
    <I18nextProvider i18n={i18n}>
      <AppAccessPanel api={api} app={app} timezone="Asia/Shanghai" />
    </I18nextProvider>,
  );
  expect(await screen.findByLabelText("Bearer 密钥")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("可编辑账号"), {
    target: { value: "mei，yu" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  const body = save.mock.calls[0][1];
  expect(body.writers).toEqual(["mei", "yu"]);
  expect(body.token).toBeUndefined();
  expect(body).not.toHaveProperty("has_token");
  expect(body.revision).toBe(7);
});

it("includes source and ingested deadlines once and promotes a record to the editable table", async () => {
  const { default: BusinessBoard } = await import("./BusinessBoard");
  const api = apiForTest();
  const feedRows = (table: string) => [
    {
      id: table + "invalid",
      revision: 1,
      updated_at: 0,
      data: { id: "C8", title: "Invalid day", due: "2001-02-29" },
    },
    {
      id: table,
      revision: 1,
      updated_at: 0,
      data: {
        id: "C7",
        title: table === "events" ? "Incoming" : "Synced",
        due: "2001-04-25",
      },
    },
  ];
  const runtime = vi.spyOn(api, "runtime").mockResolvedValue({
    writable: true,
    agent: false,
    rows: [],
    changes: {
      stamps: { source: "a".repeat(64), events: "b".repeat(64) },
      sync: null,
      tables: { source: feedRows("source"), events: feedRows("events") },
    },
  });
  render(
    <I18nextProvider i18n={i18n}>
      <BusinessBoard
        api={api}
        id={app.id}
        page={{ ...app, html: starterHtml(draft, i18n.t, "zh") }}
        active
        ask={vi.fn()}
        timezone="UTC"
      />
    </I18nextProvider>,
  );
  expect(
    await screen.findByRole("button", { name: /已逾期\s*2/ }),
  ).toBeVisible();
  expect(screen.queryByText("Invalid day", { exact: true })).toBeNull();
  const row = screen.getByText("Synced", { exact: true }).closest("article")!;
  fireEvent.click(row.querySelector("button")!);
  await waitFor(() =>
    expect(runtime).toHaveBeenCalledWith(app.id, 1, {
      op: "insert",
      table: "contracts",
      feed_stamp: "a".repeat(64),
      data: expect.objectContaining({
        title: "Synced",
        sourceKey: "source:C7",
      }),
    }),
  );
});

it("requires host-side selection and confirmation before asking an expert", async () => {
  const { AppQuestion } = await import("./AppQuestion");
  const api = apiForTest();
  vi.spyOn(api, "experts").mockResolvedValue([{ id: "mine", name: "专家甲" }]);
  const ask = vi.spyOn(api, "ask").mockResolvedValue({ text: "OK" });
  const done = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <AppQuestion api={api} id="x" version={2} prompt="hello" onDone={done} />
    </I18nextProvider>,
  );
  await screen.findByText("专家甲");
  const send = screen.getByRole("button", { name: "确认发送" });
  expect(send).toBeDisabled();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "mine" } });
  expect(ask).not.toHaveBeenCalled();
  fireEvent.click(send);
  await waitFor(() => expect(done).toHaveBeenCalledWith("OK"));
  expect(ask).toHaveBeenCalledWith("x", 2, "mine", "hello");
});

async function accessEditor(unavailable = false) {
  const { AppAccessPanel } = await import("./AppAccessPanel");
  const api = apiForTest();
  const initial = {
    revision: 2,
    members: "none" as const,
    readers: ["li"],
    writers: [],
    url: "https://api.example.org/one",
    has_token: true,
    interval_minutes: 60,
    ingest: false,
    agent: false,
    last_run: Math.floor(Date.now() / 1000),
    last_status: "ok",
  };
  vi.spyOn(api, "access").mockResolvedValue({
    ...initial,
    ...(unavailable ? { token_unavailable: true, last_run: 0 } : {}),
  });
  const save = vi
    .spyOn(api, "configure")
    .mockResolvedValue({ ...initial, revision: 3 });
  const onDirty = vi.fn();
  const onDataChange = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <AppAccessPanel
        api={api}
        app={app}
        timezone="Asia/Shanghai"
        onDirty={onDirty}
        onDataChange={onDataChange}
      />
    </I18nextProvider>,
  );
  await screen.findByLabelText("其他成员");
  return { api, save, onDirty, onDataChange };
}

it("keeps the administrator's input and identifies invalid member and source settings", async () => {
  const { save, onDirty } = await accessEditor();
  const writers = screen.getByLabelText("可编辑账号");
  const submit = screen.getByRole("button", { name: "保存" });
  expect(screen.getByRole("button", { name: "立即同步" })).toBeDisabled();
  fireEvent.change(writers, { target: { value: "yu，li" } });
  fireEvent.click(submit);
  expect(screen.getByRole("alert")).toHaveTextContent(/li.*只读/);
  expect(writers).toHaveFocus();
  fireEvent.change(writers, { target: { value: "yu" } });
  const url = screen.getByLabelText("固定 HTTPS 地址");
  fireEvent.change(url, { target: { value: "http://example.org" } });
  fireEvent.click(submit);
  expect(screen.getByRole("alert")).toHaveTextContent("HTTPS");
  expect(url).toHaveFocus();
  fireEvent.change(url, { target: { value: "https://example.org/new" } });
  fireEvent.click(submit);
  expect(screen.getByRole("alert")).toHaveTextContent(/重新输入密钥/);
  expect(screen.getByLabelText("Bearer 密钥")).toHaveFocus();
  expect(writers).toHaveValue("yu");
  expect(onDirty).toHaveBeenLastCalledWith(true);
  expect(save).not.toHaveBeenCalled();
});

it("confirms broad grants and clearing a source without exposing credentials", async () => {
  const { save, onDirty, onDataChange } = await accessEditor();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const submit = screen.getByRole("button", { name: "保存" });
  fireEvent.change(screen.getByLabelText("其他成员"), {
    target: { value: "write" },
  });
  fireEvent.change(screen.getByLabelText("固定 HTTPS 地址"), {
    target: { value: "" },
  });
  fireEvent.click(submit);
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm.mock.calls[0][0]).toContain("可编辑");
  expect(confirm.mock.calls[0][0]).toContain("清空");
  expect(save).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  fireEvent.click(submit);
  await screen.findByText("已保存权限与接入设置");
  expect(save).toHaveBeenCalledWith(
    app.id,
    expect.objectContaining({
      members: "write",
      url: "",
      token: "",
      interval_minutes: 0,
    }),
  );
  expect(onDirty).toHaveBeenLastCalledWith(false);
  expect(onDataChange).toHaveBeenCalledOnce();
});

it("resolves an invalid account from a field index and requires consent to reload stale settings", async () => {
  const { save } = await accessEditor();
  const { ApiResponseError } = await import("../../api/responseError");
  save
    .mockRejectedValueOnce(
      new ApiResponseError(
        400,
        {
          code: "WORKSPACE_APP_ACCESS",
          details: { field: "writers", index: 1 },
        },
        null,
      ),
    )
    .mockRejectedValueOnce(
      new ApiResponseError(409, { code: "WORKSPACE_APP_CHANGED" }, null),
    );
  const writers = screen.getByLabelText("可编辑账号");
  fireEvent.change(writers, { target: { value: "yu, mei" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("mei");
  expect(writers).toHaveFocus();
  fireEvent.change(writers, { target: { value: "yu" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  const reload = await screen.findByRole("button", { name: "载入最新设置" });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(reload);
  expect(confirm).toHaveBeenCalledOnce();
  expect(writers).toHaveValue("yu");
});

it("confirms replacing and removing the token on the same URL before invalidating old data", async () => {
  const { save } = await accessEditor();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const token = screen.getByLabelText("Bearer 密钥");
  const submit = screen.getByRole("button", { name: "保存" });
  fireEvent.change(token, { target: { value: "account-b-test-value" } });
  fireEvent.click(submit);
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm.mock.calls[0][0]).toMatch(/密钥.*清空旧快照/);
  expect(confirm.mock.calls[0][0]).not.toContain("account-b-test-value");
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("移除已保存的密钥"));
  fireEvent.click(submit);
  expect(confirm.mock.calls[1][0]).toMatch(/密钥.*清空旧快照/);
  expect(save).not.toHaveBeenCalled();
});

it("requires another review if the expert might have received the message", async () => {
  const { AppQuestion } = await import("./AppQuestion");
  const api = apiForTest();
  vi.spyOn(api, "experts").mockResolvedValue([{ id: "mine", name: "专家甲" }]);
  const ask = vi
    .spyOn(api, "ask")
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValue({ text: "OK" });
  const done = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <AppQuestion
        api={api}
        id="x"
        version={2}
        editable
        prompt="待核对的内容"
        onDone={done}
      />
    </I18nextProvider>,
  );
  await screen.findByText("专家甲");
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "mine" } });
  const send = () => screen.getByRole("button", { name: "确认发送" });
  fireEvent.click(send());
  expect(await screen.findByRole("alert")).toHaveTextContent("可能已经送达");
  expect(screen.queryByText("Failed to fetch")).toBeNull();
  expect(screen.queryByText("确认发送")).toBeNull();
  expect(screen.getByRole("textbox")).toHaveValue("待核对的内容");
  fireEvent.click(screen.getByRole("button", { name: "重新核对问题" }));
  expect(ask).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "修订的问题" },
  });
  fireEvent.click(send());
  await waitFor(() => expect(done).toHaveBeenCalledWith("OK"));
  expect(ask).toHaveBeenLastCalledWith("x", 2, "mine", "修订的问题");
});

it("helps an administrator replace an unreadable credential after a restore", async () => {
  const { save } = await accessEditor(true);
  expect(screen.getByRole("alert")).toHaveTextContent("无法使用原密钥");
  expect(screen.getByRole("button", { name: "立即同步" })).toBeDisabled();
  const field = screen.getByLabelText("Bearer 密钥");
  expect(field).toHaveValue("");
  expect(field).not.toHaveAttribute("placeholder", "已设置，留空保留");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.change(field, { target: { value: "replacement" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][1].token).toBe("replacement");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByLabelText("Bearer 密钥")).toHaveValue("");
});

it("lets the author recover a missing draft from the last submission without changing the release", async () => {
  const api = apiForTest();
  vi.spyOn(api, "page").mockRejectedValueOnce(
    new Error(
      JSON.stringify({
        error: {
          code: "NOT_FOUND",
          details: { draft_missing: true, last_version: 2 },
        },
      }),
    ),
  );
  const html = starterHtml(draft, i18n.t, "zh");
  const save = vi
    .spyOn(api, "save")
    .mockResolvedValue({ ...app, version: 0, html });
  vi.spyOn(api, "runtime").mockResolvedValue(emptyBoard);
  render(
    <I18nextProvider i18n={i18n}>
      <WorkspaceAppsHost
        api={api}
        visible
        narrow={false}
        draftPreviewRequest={{ id: app.id, key: 1 }}
        open={false}
        setOpen={() => {}}
        onCompose={vi.fn()}
      />
    </I18nextProvider>,
  );
  const restore = await screen.findByRole("button", {
    name: "用送审版 v2 恢复草稿",
  });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(restore);
  await waitFor(() => expect(api.page).toHaveBeenLastCalledWith(app.id, 2));
  await waitFor(() => expect(save).toHaveBeenCalledWith(app.id, html, null));
  expect(
    await screen.findByRole("heading", { name: draft.title }),
  ).toBeVisible();
});
