import i18n from "i18next";
import type {
  AppCatalog,
  WorkspaceAppsApi,
  WorkspaceApp,
} from "@dashboard/api/modules/workspaceApps";
import {
  example,
  starterHtml,
  templates,
} from "@dashboard/pages/WorkspaceApps/templates";

export function createDemoWorkspaceApps(): WorkspaceAppsApi {
  const now = Math.floor(Date.now() / 1000);
  const apps = templates.internal
    .filter((item) => item !== "tracker")
    .map<WorkspaceApp>((template) => ({
      ...example(i18n.t, template),
      id: template,
      template,
      audience: "internal",
      author: "Oteam",
      version: 1,
      mine: false,
      file: null,
      workspace_id: null,
      pending_version: 0,
      paused: false,
      created_at: now,
      updated_at: now,
    }));
  const data = new Map<string, string>();
  let pins: string[] | null = null;
  const list = async (): Promise<AppCatalog> => ({
    apps,
    admin: false,
    can_create: false,
    timezone: "UTC",
    pins: pins ?? [],
    customized: pins !== null,
    settings: { who_creates: "admins", defaults: [] },
  });
  const unavailable = async (): Promise<never> => {
    throw new Error(i18n.t("workspaceApps.limited"));
  };
  return {
    list,
    async page(id) {
      const app = apps.find((item) => item.id === id);
      if (!app) return unavailable();
      const { title, template, version } = app;
      const html = starterHtml(
        { ...app, brief: app.brief! },
        i18n.t,
        i18n.language,
      );
      return { title, template, version, html };
    },
    async pins(ids) {
      pins = ids;
      return list();
    },
    async readData(id) {
      return { content: data.get(id) ?? "" };
    },
    async saveData(id, content, expected) {
      const current = data.get(id) ?? "";
      if (expected !== undefined && expected !== current && content !== current)
        throw Object.assign(new Error(), { status: 409 });
      data.set(id, content);
      return { content };
    },
    runtime: unavailable,
    check: async () => ({ agent: false, writable: false }),
    access: unavailable,
    accountOptions: unavailable,
    configure: unavailable,
    sync: unavailable,
    experts: unavailable,
    ask: unavailable,
    ingestUrl: () => "",
    create: unavailable,
    settings: unavailable,
    prepare: unavailable,
    save: unavailable,
    history: unavailable,
    change: unavailable,
    remove: unavailable,
    events: unavailable,
    resolve: unavailable,
    eventUrl: () => "",
    shareUrl: () => "",
    publicPage: unavailable,
    feedback: unavailable,
  };
}
