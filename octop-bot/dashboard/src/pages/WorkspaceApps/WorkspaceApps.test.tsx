import { useState } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { createInstance } from "i18next";
import { JSDOM } from "jsdom";
import { I18nextProvider } from "react-i18next";
import {
  createWorkspaceAppsApi,
  type AppCatalog,
  type AppReference,
  type WorkspaceApp,
} from "../../api/modules/workspaceApps";
import { workspaceAppsApi } from "../../api/modules/workspaceAppsClient";
import zh from "../../locales/zh.json";
import en from "../../locales/en.json";
import { WorkspaceAppsHost } from "./WorkspaceAppsHost";
import PublicAppPage from "./PublicAppPage";
import { starterHtml, templates } from "./templates";
import { appDocument } from "./AppFrame";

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
  vi.restoreAllMocks();
});

const app: WorkspaceApp = {
  id: "app_01234567890123456789012345",
  title: "营收大盘",
  brief: "Private request",
  template: "revenue",
  author: "Ada",
  audience: "internal",
  file: "apps/sample/index.html",
  mine: true,
  workspace_id: "apps-7",
  version: 0,
  pending_version: 0,
  paused: false,
  created_at: 1711110010,
  updated_at: 1711110010,
};
const page = {
  title: app.title,
  template: app.template,
  version: 0,
  html: "<h1>Draft</h1>",
};
function setup(
  overrides: Partial<AppCatalog> = {},
  narrow = false,
  requestedId?: string,
) {
  let catalog: AppCatalog = {
    apps: [],
    can_create: true,
    customized: false,
    admin: false,
    pins: [],
    settings: { defaults: [], who_creates: "members" },
    timezone: "UTC",
    ...overrides,
  };
  const api = createWorkspaceAppsApi(async () => {
    throw new Error("Unexpected API request");
  }, "https://example.test");
  const onCompose = vi.fn(
    async (_id: string, _draft: string, _app: AppReference) => {},
  );
  const onShareToChat = vi.fn(async (_title: string, _url: string) => {});
  vi.spyOn(api, "list").mockImplementation(async () => catalog);
  vi.spyOn(api, "page").mockImplementation(async (id, version) => ({
    ...page,
    title: catalog.apps.find((item) => item.id === id)!.title,
    version: version ?? 1,
  }));
  vi.spyOn(api, "create").mockImplementation(async ({ html: _, ...draft }) => {
    const created = { ...app, ...draft };
    catalog = { ...catalog, apps: [created] };
    return created;
  });
  vi.spyOn(api, "pins").mockImplementation(async (pins) => {
    catalog = {
      ...catalog,
      pins: pins ?? catalog.settings.defaults,
      customized: pins !== null,
    };
    return catalog;
  });
  vi.spyOn(api, "settings").mockImplementation(async (settings) => {
    catalog = { ...catalog, settings };
    return catalog;
  });
  vi.spyOn(api, "prepare").mockResolvedValue(app);
  vi.spyOn(api, "change").mockImplementation(async (_, body) => {
    const updated =
      body.action === "submit"
        ? { ...app, pending_version: 1 }
        : { ...app, version: body.version };
    catalog = { ...catalog, apps: [updated] };
    return updated;
  });
  function Harness({ activeAppId }: { activeAppId?: string }) {
    const [open, setOpen] = useState(true);
    return (
      <I18nextProvider i18n={i18n}>
        <WorkspaceAppsHost
          api={api}
          activeAppId={activeAppId}
          requestedId={requestedId}
          narrow={narrow}
          visible
          inlineTrigger
          open={open}
          setOpen={setOpen}
          onCompose={onCompose}
          onShareToChat={onShareToChat}
        />
      </I18nextProvider>
    );
  }
  const { rerender } = render(<Harness />);
  return {
    api,
    onCompose,
    onShareToChat,
    activate: (id: string) => rerender(<Harness activeAppId={id} />),
  };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const findFrame = (title: string) =>
  screen.findByTitle(
    (text, node) => text === title && node?.tagName === "IFRAME",
  );

it("prefills a private single-file template, opens its preview and leaves sending to the user", async () => {
  const { api, onCompose } = setup();
  fireEvent.click(await screen.findByText("营收大盘"));
  expect(screen.getByLabelText("应用名称")).toHaveValue("营收大盘");
  expect(screen.getByLabelText("想做一个什么样的应用")).toHaveValue(
    zh.workspaceApps.examples.revenue.brief,
  );
  click("换一个例子");
  expect(screen.getByLabelText("应用名称")).toHaveValue("代码与发版看板");
  click("下一步");
  const frame = await findFrame("代码与发版看板");
  expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  expect(frame.getAttribute("srcdoc")).toContain("window.oteam");
  expect(api.create).toHaveBeenCalledOnce();
  expect(api.create).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "代码与发版看板",
      audience: "internal",
      template: "release",
      html: expect.stringContaining("示例数据"),
    }),
  );
  expect(onCompose).toHaveBeenCalledWith(
    "apps-7",
    expect.stringContaining(app.file!),
    { id: app.id, title: "代码与发版看板" },
  );
  expect(api.change).not.toHaveBeenCalled();
  expect(api.page).toHaveBeenCalledWith(app.id, 0);
});

it("requires both fields and retains one recoverable draft if the new tab cannot open", async () => {
  const { api, onCompose } = setup();
  onCompose.mockRejectedValueOnce(new Error("No more tabs"));
  fireEvent.click(await screen.findByRole("button", { name: "新建应用" }));
  expect(button("下一步")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("应用名称"), {
    target: { value: "  " },
  });
  fireEvent.change(screen.getByLabelText("想做一个什么样的应用"), {
    target: { value: "Plan" },
  });
  expect(button("下一步")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("应用名称"), {
    target: { value: "My own" },
  });
  click("下一步");
  expect(await screen.findByRole("alert")).toHaveTextContent("No more tabs");
  expect(api.create).toHaveBeenCalledOnce();
  expect(await findFrame("My own")).toBeInTheDocument();
  click("交给智能体修改");
  await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(app.id));
  expect(api.create).toHaveBeenCalledOnce();
});

it("opens an external feedback draft on a phone without publishing the brief", async () => {
  const { api, onCompose } = setup({}, true);
  await screen.findByText("还没有应用");
  click("对外");
  click("新建应用");
  click(/反馈表单/);
  fireEvent.change(screen.getByLabelText("想做一个什么样的应用"), {
    target: { value: "Private request" },
  });
  click("下一步");
  await waitFor(() => expect(onCompose).toHaveBeenCalledOnce());
  const input = vi.mocked(api.create).mock.calls[0][0];
  expect(input.audience).toBe("external");
  expect(input.template).toBe("feedback");
  expect(input.html).not.toContain(input.brief);
  expect(api.change).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByTitle("反馈表单")).toBeNull();
});

it("filters by author, pins an app and respects the creation policy", async () => {
  const released = {
    ...app,
    version: 1,
    mine: false,
    brief: null,
    file: null,
    workspace_id: null,
  };
  const { api } = setup({ apps: [released], can_create: false });
  await screen.findByText(app.title);
  expect(screen.queryByText("新建应用")).toBeNull();
  click("搜索应用");
  const field = screen.getByRole("searchbox");
  fireEvent.change(field, { target: { value: "unrelated" } });
  expect(screen.getByText("没有找到匹配的应用")).toBeVisible();
  fireEvent.change(field, { target: { value: "ada" } });
  click("固定到右边栏");
  expect(await screen.findByRole("button", { name: "取消固定" })).toBeEnabled();
  expect(api.pins).toHaveBeenCalledWith([app.id]);
  fireEvent.click(within(screen.getByRole("dialog")).getByTitle(app.title));
  await waitFor(() => expect(api.page).toHaveBeenCalledWith(app.id, undefined));
  expect(screen.queryByText("提交上架")).toBeNull();
  expect(screen.queryByLabelText("源码")).toBeNull();
});

it("shares only a published title and URL to chat, never a private brief or draft", async () => {
  const live = { ...app, version: 1, id: "app_live", title: "Published" };
  const { onShareToChat, onCompose } = setup({ apps: [app, live] });
  await screen.findByText(live.title);
  fireEvent.click(screen.getAllByLabelText("营收大盘 的更多操作")[0]);
  expect(screen.queryByText("分享到聊天")).toBeNull();
  click("返回");
  click("Published 的更多操作");
  click("分享到聊天");
  await waitFor(() => expect(button("分享到聊天")).toBeEnabled());
  expect(onShareToChat).toHaveBeenCalledWith(
    live.title,
    "https://example.test/sessions?apps=app_live",
  );
  expect(onCompose).not.toHaveBeenCalled();
});

it("refreshes review status when an administrator approves in another session", async () => {
  const submitted = { ...app, pending_version: 2 };
  const { api } = setup({ apps: [submitted] });
  fireEvent.click((await screen.findAllByText(app.title))[0]);
  await findFrame(app.title);
  click("管理");
  expect(screen.getByText(/版本 v2 正在等待/)).toBeVisible();
  const old = await api.list();
  vi.mocked(api.list).mockResolvedValue({
    ...old,
    apps: [{ ...app, version: 2 }],
  });
  click("刷新");
  expect(await screen.findByText("已上架 v2")).toBeInTheDocument();
  expect(screen.queryByText(/版本 v2 正在等待/)).toBeNull();
  expect(screen.getByRole("textbox", { name: /成员链接/ })).toHaveValue(
    `https://example.test/sessions?apps=${app.id}`,
  );
});

it("opens authenticated member links at the released version and never links to a draft", async () => {
  const shared = {
    ...app,
    version: 4,
    pending_version: 5,
    mine: false,
    brief: null,
    file: null,
    workspace_id: null,
  };
  const { api } = setup({ apps: [shared] }, false, app.id);
  await findFrame(app.title);
  expect(api.page).toHaveBeenCalledWith(app.id, undefined);
  expect(api.shareUrl(app.id, "internal")).toBe(
    `https://example.test/sessions?apps=${app.id}`,
  );
  expect(api.shareUrl(app.id, "external")).toBe(
    `https://example.test/share/apps/${app.id}`,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows an unavailable notice instead of opening a private draft through a member link", async () => {
  const { api } = setup({ apps: [app] }, true, app.id);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    zh.workspaceApps.linkUnavailable,
  );
  expect(api.page).not.toHaveBeenCalled();
});

it("saves administrator defaults only for live internal apps", async () => {
  const released = {
    ...app,
    id: "app_01234567890123456789012346",
    version: 1,
    title: "Released",
  };
  const { api } = setup({ apps: [app, released], admin: true });
  fireEvent.click(await screen.findByRole("button", { name: "应用设置" }));
  expect(screen.queryByText(app.title)).toBeNull();
  fireEvent.click(screen.getByLabelText("仅管理员"));
  fireEvent.click(screen.getByLabelText("Released"));
  click("保存");
  await waitFor(() =>
    expect(api.settings).toHaveBeenCalledWith({
      who_creates: "admins",
      defaults: [released.id],
    }),
  );
});

it("follows app tabs when previewing and preserves unsaved source or a closed panel", async () => {
  const other = { ...app, id: "app_other", title: "Other" };
  const { activate, api } = setup({ apps: [app, other] });
  fireEvent.click((await screen.findAllByText(app.title))[0]);
  await findFrame(app.title);
  activate(other.id);
  await findFrame(other.title);
  expect(api.page).toHaveBeenLastCalledWith(other.id, 0);
  click("源码");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "kept" } });
  activate(app.id);
  expect(screen.getByRole("textbox")).toHaveValue("kept");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: page.html },
  });
  click("返回");
  await findFrame(other.title);
  click("关闭");
  activate(other.id);
  expect(
    screen.queryByRole("complementary", { name: zh.workspaceApps.preview }),
  ).toBeNull();
});

it("keeps unsaved HTML on a conflict and submits only the displayed saved source", async () => {
  const { api } = setup({ apps: [app] });
  const save = vi
    .spyOn(api, "save")
    .mockRejectedValueOnce(new Error("Draft changed"))
    .mockResolvedValueOnce({ ...page, html: "edited" });
  fireEvent.click((await screen.findAllByText(app.title))[0]);
  await findFrame(app.title);
  click("源码");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "edited" },
  });
  click("保存");
  expect(await screen.findByRole("alert")).toHaveTextContent("Draft changed");
  expect(screen.getByRole("textbox")).toHaveValue("edited");
  expect(save).toHaveBeenCalledWith(app.id, "edited", page.html);
  click("保存");
  await findFrame(app.title);
  click("提交上架");
  expect(api.change).not.toHaveBeenCalled();
  click("提交上架");
  await waitFor(() =>
    expect(api.change).toHaveBeenCalledWith(
      app.id,
      expect.objectContaining({
        action: "submit",
        version: 0,
        expected: "edited",
      }),
    ),
  );
  expect(await screen.findByText(/版本 v1 正在等待/)).toBeVisible();
});

it("shows the frozen version to a reviewer, without the private data bridge, before approval", async () => {
  const submitted = {
    ...app,
    version: 1,
    pending_version: 3,
    mine: false,
    workspace_id: null,
  };
  const { api } = setup({ apps: [submitted], admin: true });
  fireEvent.click((await screen.findAllByText(app.title))[0]);
  await findFrame(app.title);
  click("审核 v3");
  await waitFor(() => expect(button("通过并上架")).toBeEnabled());
  expect(api.page).toHaveBeenLastCalledWith(app.id, 3);
  expect((await findFrame(app.title)).getAttribute("srcdoc")).not.toContain(
    "window.oteam",
  );
  expect(api.change).not.toHaveBeenCalled();
  click("通过并上架");
  await waitFor(() =>
    expect(api.change).toHaveBeenCalledWith(
      app.id,
      expect.objectContaining({ action: "approve", version: 3 }),
    ),
  );
});

it("renders feedback in the host and never sends the guest a data channel", async () => {
  vi.spyOn(workspaceAppsApi, "publicPage").mockResolvedValue({
    ...page,
    version: 1,
    template: "feedback",
  });
  const submit = vi
    .spyOn(workspaceAppsApi, "feedback")
    .mockResolvedValue({ ok: true });
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={["/share/apps/demo"]}>
        <Routes>
          <Route path="/share/apps/:appId" element={<PublicAppPage />} />
        </Routes>
      </MemoryRouter>
    </I18nextProvider>,
  );
  const frame = await screen.findByTitle(app.title);
  expect(frame.getAttribute("srcdoc")).not.toContain("window.oteam");
  expect(button("提交反馈")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("你的反馈"), {
    target: { value: " Works " },
  });
  click("提交反馈");
  expect(await screen.findByRole("status")).toHaveTextContent("已收到反馈");
  expect(submit).toHaveBeenCalledWith("demo", "Works");
});

it("preserves an import while changing chart dates, sources and priorities", async () => {
  for (const template of ["revenue", "radar", "release"] as const) {
    const save = vi.fn(async (_value: string[][]) => {});
    const html = starterHtml(
      { title: "Board", brief: "Test", audience: "internal", template },
      i18n.t,
      "zh",
    );
    const dom = new JSDOM(html, {
      runScripts: "dangerously",
      beforeParse(win) {
        Object.assign(win, { oteam: { load: async () => null, save } });
      },
    });
    try {
      const doc = dom.window.document;
      const setFilter = (id: string, value: string) => {
        const control = doc.querySelector<HTMLSelectElement>("#" + id)!;
        control.value = value;
        control.dispatchEvent(new dom.window.Event("change"));
      };
      const editor = doc.querySelector<HTMLTextAreaElement>("#source")!;
      editor.value = template === "revenue" ? "12-01,240.75,12" : "A,B,1";
      const typed = editor.value;
      if (template === "revenue") {
        setFilter("period", "7");
        expect(
          doc.querySelector("polyline")?.getAttribute("points")?.split(" "),
        ).toHaveLength(7);
      } else {
        setFilter("priority", "1");
        expect(doc.querySelectorAll(".entry")).toHaveLength(2);
        setFilter("origin", template === "radar" ? "GitHub" : "docs/start");
        expect(doc.querySelectorAll(".entry")).toHaveLength(1);
      }
      expect(editor.value).toBe(typed);
      doc.querySelector<HTMLButtonElement>("#apply")!.click();
      expect(save).toHaveBeenCalledWith([typed.split(",")]);
      await waitFor(() =>
        expect(doc.querySelector("#badge")?.textContent).toBe("我的数据"),
      );
      if (template === "revenue")
        expect(doc.querySelector("#stats")?.textContent).toContain("240.75");
    } finally {
      dom.window.close();
    }
  }
});

it("builds bilingual single-file templates with escaped titles, no private prompt and a restrictive frame policy", () => {
  for (const language of ["zh", "en"]) {
    const t = i18n.getFixedT(language);
    for (const audience of ["internal", "external"] as const) {
      for (const template of [...templates[audience], "blank" as const]) {
        const html = starterHtml(
          {
            audience,
            template,
            title: "</title><img>",
            brief: "sensitive brief",
          },
          t,
          language,
        );
        expect(html).not.toContain("sensitive brief");
        expect(html).not.toContain("workspaceApps.");
        expect(html).not.toContain("</title><img>");
        const doc = appDocument(html, false);
        expect(doc).toContain("default-src 'none'");
        expect(doc).toContain("form-action 'none'");
        expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(
          doc.indexOf("<style>"),
        );
      }
    }
  }
});
