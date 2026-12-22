import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { OctopDesktopBridge } from "./index";

test("preload exposes the unified Oteam desktop bridge without bot-only hooks", async (t) => {
  const stub = `
    import { EventEmitter } from 'node:events';
    export const ipcRenderer = new EventEmitter();
    ipcRenderer.invoke = async (...args) => { globals.set("lastInvocation", args); return true; };
    export const globals = new Map();
    export const contextBridge = { exposeInMainWorld: (key, value) => globals.set(key, value) };
  `;
  const url = "data:text/javascript," + encodeURIComponent(stub);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return specifier === "electron" ? { url, shortCircuit: true } : next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());

  const { globals } = await import(url) as {
    globals: Map<string, OctopDesktopBridge>;
  };
  await import(new URL("./index.ts?unified", import.meta.url).href);
  const bridge = globals.get("octopDesktop");
  assert.ok(bridge);
  assert.equal("botOnly" in bridge, false);
  assert.equal("showBotOrb" in bridge, false);
  assert.equal("onBotShortcut" in bridge, false);
  assert.equal("onOpenBotSettings" in bridge, false);
  assert.equal("windowsMenu" in bridge, false);
  assert.equal(typeof bridge.getPlatformInfo, "function");
  assert.equal(typeof bridge.checkForUpdates, "function");
  assert.equal(typeof bridge.installUpdate, "function");
  assert.equal(bridge.localFiles.platform, process.platform);
  for (const action of ["reveal", "copy"] as const) {
    assert.equal(await bridge.localFiles[action]("a path"), true);
    assert.deepEqual(globals.get("lastInvocation"), ["octop:local-file-action", action, "a path"]);
  }
});
