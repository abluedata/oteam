import { pluginsApi, type InstalledPlugin } from "../../api/modules/plugins";
import { createPluginUiHost } from "./host";
import { unregisterPluginRenderers } from "./registry";
import type { PluginUiModule } from "./types";

const loadedPlugins = new Set<string>();
const blobUrls: string[] = [];

/**
 * Dynamically import a plugin ESM via authenticated fetch + blob URL.
 * Plugins must ship a self-contained ``ui/dist/index.js`` (no relative imports).
 */
async function importPluginEsm(
  pluginId: string,
  entryRel: string,
): Promise<PluginUiModule> {
  const source = await pluginsApi.fetchUiEntrySource(pluginId, entryRel);
  const blob = new Blob([source], { type: "text/javascript" });
  const blobUrl = URL.createObjectURL(blob);
  blobUrls.push(blobUrl);
  return (await import(/* @vite-ignore */ blobUrl)) as PluginUiModule;
}

function runSetup(mod: PluginUiModule, pluginId: string): void {
  const host = createPluginUiHost(pluginId);
  const setup = mod.setup ?? mod.default?.setup;
  if (typeof setup === "function") {
    setup(host);
  }
}

/** Load UI modules for installed plugins that declare ``ui.entry``. */
export async function loadInstalledPluginUis(
  plugins: InstalledPlugin[],
): Promise<void> {
  for (const plugin of plugins) {
    if (plugin.error || !plugin.ui?.entry) continue;
    if (loadedPlugins.has(plugin.id)) continue;
    try {
      const mod = await importPluginEsm(plugin.id, plugin.ui.entry);
      unregisterPluginRenderers(plugin.id);
      runSetup(mod, plugin.id);
      loadedPlugins.add(plugin.id);
    } catch (err) {
      console.warn(`[plugin-ui] failed to load ${plugin.id}:`, err);
    }
  }
}

/**
 * Force re-fetch and re-register UI modules (after install/uninstall in Admin).
 * Keeps builtin renderers; drops previously loaded third-party UI blobs.
 */
export async function reloadPluginToolUis(
  plugins: InstalledPlugin[],
): Promise<void> {
  resetPluginUiLoader();
  await loadInstalledPluginUis(plugins);
}

/** Drop cached load state (e.g. after uninstall); blob URLs are revoked. */
export function resetPluginUiLoader(): void {
  for (const id of loadedPlugins) {
    unregisterPluginRenderers(id);
  }
  loadedPlugins.clear();
  while (blobUrls.length) {
    const url = blobUrls.pop();
    if (url) URL.revokeObjectURL(url);
  }
}

export function isPluginUiLoaded(pluginId: string): boolean {
  return loadedPlugins.has(pluginId);
}
