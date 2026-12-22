import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { IpcMainInvokeEvent } from "electron";
import { localPath, performFileAction, trustedFileRequest } from "./local-files";

test("only accepts the Dashboard main frame, including the configured dev origin", () => {
  const event = (url: string, subframe = false) => {
    const frame = { url };
    return { senderFrame: frame, sender: { mainFrame: subframe ? {} : frame } } as IpcMainInvokeEvent;
  };
  assert.ok(trustedFileRequest(event("octop://app/sessions"), "octop://app"));
  assert.ok(trustedFileRequest(event("http://localhost:5173/"), "http://localhost:5173"));
  assert.ok(!trustedFileRequest(event("octop://app.evil/"), "octop://app"));
  assert.ok(!trustedFileRequest(event("octop://app/", true), "octop://app"));
  assert.ok(!trustedFileRequest(event("octop://app/"), null));
});

test("accepts local paths only and converts drive paths for Windows Explorer", () => {
  const file = "/Users/demo/.gemini/a b#2.dmg";
  assert.equal(localPath(file, "darwin"), file);
  assert.equal(localPath("D:/项目/报告 (1).zip", "win32"), "D:\\项目\\报告 (1).zip");
  for (const value of ["../x", "file:///tmp/x", "https://a", "//host/share", "x\0x", null, 42]) {
    assert.equal(localPath(value, "darwin"), null);
    assert.equal(localPath(value, "win32"), null);
  }
  for (const value of ["C:relative", "C:/foo:stream", "C:/../x", "C:/NUL.txt", "\\\\server\\file"]) {
    assert.equal(localPath(value, "win32"), null);
  }
});

test("reveals or copies the exact existing entry, never opens or executes it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oteam-reveal-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "构建包 #1.dmg");
  await writeFile(file, "");
  const calls: string[] = [];
  const services = {
    showItemInFolder: (path: string) => {
      calls.push("reveal " + path);
    },
    copy: async (path: string) => {
      calls.push("copy " + path);
    },
  };
  assert.ok(await performFileAction("reveal", file, services));
  assert.ok(await performFileAction("reveal", dir, services));
  assert.ok(await performFileAction("copy", file, services));
  assert.ok(!(await performFileAction("open", file, services)));
  assert.ok(!(await performFileAction("reveal", join(dir, "missing"), services)));
  assert.deepEqual(calls, ["reveal " + file, "reveal " + dir, "copy " + file]);
});
