import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  APP_ID,
  DESKTOP_ARTIFACT_PREFIX,
  PORTABLE_ARTIFACT_PREFIX,
  PRODUCT_NAME,
} from "./product";

test("single desktop client identity stays aligned to Oteam", () => {
  assert.equal(PRODUCT_NAME, "Oteam");
  assert.equal(APP_ID, "com.abluedata.oteam");
  assert.equal(DESKTOP_ARTIFACT_PREFIX, "Oteam-desktop");
  assert.equal(PORTABLE_ARTIFACT_PREFIX, "Oteam-portable");
});

test("legacy standalone Octop Bot builder config is removed", () => {
  const desktopSrc = resolve(import.meta.dirname, "..");
  assert.equal(existsSync(resolve(desktopSrc, "electron-builder.bot.cjs")), false);
  assert.equal(existsSync(resolve(desktopSrc, "electron-builder.config.ts")), true);
});
