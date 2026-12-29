import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { MessageChannel } from "node:worker_threads";
import { JSDOM } from "jsdom";
import { createWorkspaceAppsApi } from "../../api/modules/workspaceApps";
import zh from "../../locales/zh.json";
import en from "../../locales/en.json";
import { starterHtml, templates } from "./templates";
import { appDocument } from "./AppFrame";
import { WorkspaceAppsHost } from "./WorkspaceAppsHost";

vi.unmock("react-i18next");
const i18n = createInstance();
beforeAll(async () => {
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
  vi.spyOn(api, "runtime").mockResolvedValue({
    rows: [],
    writable: true,
    agent: false,
  });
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
it("renders a controlled tracker and saves an entry using the draft scope", async () => {
  expect(templates.internal).toContain("tracker");
  const api = apiForTest();
  const runtime = vi
    .spyOn(api, "runtime")
    .mockResolvedValue({ rows: [], writable: true, agent: false });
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
  const result = (table: string) => ({
    writable: table === "contracts",
    agent: false,
    rows:
      table === "contracts"
        ? []
        : [
            {
              id: table + "invalid",
              revision: 1,
              data: { id: "C8", title: "Invalid day", due: "2001-02-29" },
            },
            {
              id: table,
              revision: 1,
              data: {
                id: "C7",
                title: table === "events" ? "Incoming" : "Synced",
                due: "2001-04-25",
              },
            },
          ],
  });
  const runtime = vi
    .spyOn(api, "runtime")
    .mockImplementation(async (_id, _version, action) => result(action.table));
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
      data: expect.objectContaining({
        title: "Synced",
        sourceKey: "source:C7",
      }),
    }),
  );
});

it("requires host-side selection and confirmation before asking an expert", async () => {
  const { AppQuestion } = await import("./AppQuestion");
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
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
