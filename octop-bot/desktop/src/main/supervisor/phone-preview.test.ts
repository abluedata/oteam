import assert from "node:assert/strict";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { phonePreview, profileIssue } from "./phone-preview";
import { APP_ID, PRODUCT_NAME } from "../../shared/product";

test("preview packaging changes neither the stable app nor dev identities", () => {
  assert.equal(phonePreview(false, "Oteam 互联测试版", "darwin"), false);
  assert.equal(phonePreview(true, PRODUCT_NAME, "darwin"), false);
  assert.equal(phonePreview(true, "Oteam 互联测试版", "darwin"), true);
  assert.equal(phonePreview(true, "Oteam 互联测试版", "linux"), false);
  assert.equal(APP_ID, "com.abluedata.oteam");
  assert.equal(PRODUCT_NAME, "Oteam");
});

test("the local Mac preview refuses to share an open database and never creates a new one", {
  skip: process.platform !== "darwin",
}, async () => {
  const folder = mkdtempSync(join(tmpdir(), "oteam preview "));
  try {
    assert.equal(await profileIssue(folder), null);
    const fd = openSync(join(folder, "octop.db"), "wx", 0o600);
    try {
      assert.equal(await profileIssue(folder), "in-use");
    } finally {
      closeSync(fd);
    }
    assert.equal(await profileIssue(folder), null);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a failed profile check is distinguishable from a free database", async () => {
  const folder = mkdtempSync(join(tmpdir(), "oteam preview "));
  try {
    closeSync(openSync(join(folder, "octop.db"), "wx", 0o600));
    assert.equal(await profileIssue(folder, async () => { throw new Error("check failed"); }), "unknown");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
