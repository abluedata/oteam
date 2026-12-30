import type { AppAccessInfo, AppPolicy } from "../../api/modules/workspaceApps";
import type { TFunction } from "i18next";

export type Setting = AppPolicy & { token?: string };
export type Problem = { field?: string; message: string; stale?: boolean };

function accounts(value: string) {
  return [
    ...new Set(
      value
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

export function readAccess(
  form: HTMLFormElement,
  state: AppAccessInfo,
): Setting {
  const data = new FormData(form);
  const value = (name: string) => String(data.get(name) ?? "").trim();
  const url = value("url");
  return {
    revision: state.revision,
    members: value("members") as AppPolicy["members"],
    readers: accounts(value("readers")),
    writers: accounts(value("writers")),
    url,
    token: data.has("clear")
      ? ""
      : value("token") || (!url && state.url ? "" : undefined),
    agent: data.has("agent"),
    ingest: data.has("ingest"),
    interval_minutes: url ? Number(value("interval")) : 0,
  };
}
export function hasChanges(values: Setting, state: AppAccessInfo) {
  return (
    values.members !== state.members ||
    values.url !== state.url ||
    values.agent !== state.agent ||
    values.ingest !== state.ingest ||
    values.interval_minutes !== state.interval_minutes ||
    values.token !== undefined ||
    JSON.stringify(values.writers) !== JSON.stringify(state.writers) ||
    JSON.stringify(values.readers) !== JSON.stringify(state.readers)
  );
}

function validEndpoint(url: string) {
  try {
    const address = new URL(url);
    return (
      address.protocol === "https:" &&
      !address.port &&
      !address.username &&
      !address.password &&
      !/[?#\\]/.test(url) &&
      /^[!-~]+$/.test(url) &&
      address.hostname !== "localhost" &&
      !address.hostname.endsWith(".local")
    );
  } catch {
    return false;
  }
}

export function validateAccess(
  input: Setting,
  state: AppAccessInfo,
  t: TFunction,
): Problem | undefined {
  const duplicate = input.readers.find((name) => input.writers.includes(name));
  if (duplicate)
    return {
      field: "writers",
      message: t("workspaceApps.accessPanel.duplicate", { name: duplicate }),
    };
  for (const key of ["writers", "readers"] as const) {
    if (input[key].length > 100 || input[key].some((name) => name.length > 128))
      return { field: key, message: t("workspaceApps.accessPanel.tooMany") };
  }
  if ((input.url && !validEndpoint(input.url)) || (!input.url && input.token))
    return { field: "url", message: t("workspaceApps.accessPanel.invalidUrl") };
  if (input.token && !/^[!-~]+$/.test(input.token))
    return {
      field: "token",
      message: t("workspaceApps.accessPanel.invalidToken"),
    };
  if (
    input.url &&
    state.has_token &&
    input.url !== state.url &&
    input.token === undefined
  )
    return { field: "token", message: t("workspaceApps.accessPanel.reenter") };
}

export function reviewAccess(
  input: Setting,
  state: AppAccessInfo,
  t: TFunction,
) {
  const risks = [];
  if (
    input.members !== state.members &&
    (input.members === "write" ||
      (state.members === "none" && input.members === "read"))
  )
    risks.push(
      t("workspaceApps.accessPanel.broaden", {
        role: t("workspaceApps.accessPanel." + input.members),
      }),
    );
  if (state.url && state.url !== input.url)
    risks.push(t("workspaceApps.accessPanel.replaceSource"));
  else if (
    state.url &&
    input.token !== undefined &&
    (state.has_token || input.token)
  )
    risks.push(t("workspaceApps.accessPanel.replaceCredential"));
  if (input.token === "" && state.has_token)
    risks.push(t("workspaceApps.accessPanel.removeToken"));
  if (input.url && input.url !== state.url && input.members !== "none")
    risks.push(t("workspaceApps.accessPanel.sourceVisible"));
  return (
    !risks.length ||
    window.confirm(
      [...risks, t("workspaceApps.accessPanel.confirm")].join("\n"),
    )
  );
}
