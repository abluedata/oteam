import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { splitExpertAvatarUrl } from "../url";
import {
  EXPERT_AVATAR_PRESETS,
  canonicalExpertPresetId,
  expertPresetSrc,
  expertPortraitSrc,
} from "./expert";

describe("expert avatar presets", () => {
  it("offers exactly one tile per bundled expert with the default first", () => {
    const portraits = readdirSync(
      resolve(__dirname, "../../../../public/experts/avatars"),
    )
      .filter((name) => name.endsWith(".svg") && !name.startsWith("team-"))
      .map((name) => name.slice(0, -4));
    const ids = EXPERT_AVATAR_PRESETS.map(({ id }) => id);
    expect(ids[0]).toBe("default");
    expect(ids.sort()).toEqual(portraits.sort());
  });

  it("keeps each saved portrait distinct and versions only displayed images", () => {
    expect(canonicalExpertPresetId(null)).toBeNull();
    for (const { id, src } of EXPERT_AVATAR_PRESETS) {
      const stored = expertPresetSrc(id);
      expect(stored).toBe(`/experts/avatars/${id}.svg`);
      expect(src).toBe(expertPortraitSrc(stored));
      expect(src).not.toBe(stored);
      expect(expertPortraitSrc(src!)).toBe(src);
      const { imageUrl, presetId } = splitExpertAvatarUrl(stored);
      expect(imageUrl).toBeNull();
      expect(canonicalExpertPresetId(presetId)).toBe(
        id === "default" ? null : id,
      );
    }
  });

  it("leaves photos and team portraits alone", () => {
    for (const url of [
      "https://example.org/experts/avatars/default.svg",
      "/api/agents/example/avatar?v=2",
      "/experts/avatars/team-host.svg",
      "blob:local-image",
    ])
      expect(expertPortraitSrc(url)).toBe(url);
  });
});
