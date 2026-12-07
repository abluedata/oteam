import agentlyCli from "./agently-cli.png";
import dingtalkCli from "./dingtalk-cli.png";
import feishuCli from "./feishu-cli.png";
import github from "./github.svg";
import notion from "./notion.png";
import obsidianCli from "./obsidian-cli.svg";
import wecomCli from "./wecom-cli.png";
import weknora from "./weknora.svg";

export const CONNECTOR_LOGOS: Record<string, string> = {
  "agently-cli": agentlyCli,
  "dingtalk-cli": dingtalkCli,
  "feishu-cli": feishuCli,
  github,
  notion,
  "obsidian-cli": obsidianCli,
  "wecom-cli": wecomCli,
  weknora,
};

export function getConnectorLogo(kind: string): string | undefined {
  if (!kind) return undefined;
  const direct = CONNECTOR_LOGOS[kind];
  if (direct) return direct;
  // Tolerate minor kind drift between a connector instance and the catalog
  // (e.g. a dev-era "baidu_map" persisted on an instance vs the finalized
  // "baidu-map" used as the logo key). Without this, the chat connector
  // picker (which renders instance.kind) falls back to a placeholder while
  // the catalog grid (entry.kind) still shows the logo.
  const normalized = kind.toLowerCase().replace(/[_\s]+/g, "-");
  if (normalized !== kind) {
    const fallback = CONNECTOR_LOGOS[normalized];
    if (fallback) return fallback;
  }
  return undefined;
}
