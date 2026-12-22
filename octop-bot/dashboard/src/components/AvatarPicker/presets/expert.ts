import { publicUrl } from "../../../utils/publicUrl";
import type { AvatarPreset } from "../types";

/** Bundled expert portraits under ``public/experts/avatars/``, in picker order. */
const EXPERT_PORTRAIT_IDS = [
  "general-assistant",
  "expert-git",
  "expert-flowchart",
  "expert-docs",
  "expert-api",
  "expert-ops",
  "expert-engineering",
  "scene-tech",
  "scene-office",
  "scene-data",
  "scene-education",
  "scene-healthcare",
  "scene-marketing",
  "scene-content-creation",
  "scene-design",
  "scene-media",
  "scene-ecommerce",
  "scene-finance",
  "scene-hr",
  "scene-legal",
  "scene-default",
  "ai-coding-coach",
  "ai-safety-guardian",
  "business-operations",
  "clinical-learning-subscription",
  "cvm-ai-doctor",
  "cvm-cluster-doctor",
  "karpathy-knowledge-base",
  "meituan-living-assistant",
  "multi-agent-orchestrator",
  "news-trend",
  "office-automation",
  "parenting-companion",
  "stock-assistant",
  "superpowers-methodology",
  "tencentcloud-api",
  "wechat-ops",
] as const;

export function canonicalExpertPresetId(id: string | null): string | null {
  return !id || id === "default" ? null : id;
}

export function expertPresetSrc(id: string): string {
  return `/experts/avatars/${id}.svg`;
}

// The server caches public portraits for a day. Only version the displayed
// image, never the stored preset URL or uploaded / external images.
const portraitUrls = new Set(
  ["default", ...EXPERT_PORTRAIT_IDS].map(expertPresetSrc),
);

export function expertPortraitSrc(url: string): string {
  return portraitUrls.has(url) ? publicUrl(url) + "?v=oteam1" : url;
}

/** Prefabricated expert portraits; first tile is the bundled default portrait. */
export const EXPERT_AVATAR_PRESETS: AvatarPreset[] = [
  {
    id: "default",
    labelKey: "adminUsers.avatarDefault",
    src: expertPortraitSrc(expertPresetSrc("default")),
  },
  ...EXPERT_PORTRAIT_IDS.map(
    (id): AvatarPreset => ({
      id,
      label: id,
      src: expertPortraitSrc(expertPresetSrc(id)),
    }),
  ),
];
