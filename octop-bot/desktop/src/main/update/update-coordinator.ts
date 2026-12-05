/**
 * Select the Oteam release for this shell's product, platform, and channel.
 * Only the main process reads the feed and chooses the installer URL.
 */

import { isNewer, parseVersion } from "../supervisor/version";

export const UPDATE_API_URL = "https://api.github.com/repos/abluedata/oteam/releases?per_page=100";
const DOWNLOAD_BASE = "https://github.com/abluedata/oteam/releases/download/";

export interface DownloadAsset {
  name: string;
  ext: string;
  url: string;
}

export interface SelectedRelease {
  tag: string;
  asset: DownloadAsset;
}

type NameForRelease = (pythonVersion: string, electronVersion: string) => string[];

export function platformInstallerNames(
  platform: NodeJS.Platform,
  arch: string,
  botOnly: boolean,
): NameForRelease | null {
  if (botOnly) {
    return platform === "win32" && arch === "x64"
      ? (_python, electron) => [`Octop-Bot-Setup-${electron}-x64.exe`]
      : null;
  }
  if (arch !== "arm64" && arch !== "x64") return null;
  const ciArch = arch === "x64" ? "amd64" : arch;
  if (platform === "darwin") {
    return (python, electron) => [
      `Octop-desktop-darwin-${ciArch}-${python}.dmg`,
      `Octop-desktop-mac-${arch}-${electron}.dmg`,
    ];
  }
  if (platform === "win32") {
    return (python, electron) => [
      `Octop-desktop-windows-${ciArch}-${python}.exe`,
      `Octop-desktop-win-${arch}-${electron}.exe`,
    ];
  }
  return null;
}

export function isValidAssetUrl(url: string): boolean {
  if (!url.startsWith(DOWNLOAD_BASE)) return false;
  const [tag, file, ...extra] = url.slice(DOWNLOAD_BASE.length).split("/");
  return RELEASE_TAG.test(tag ?? "") && /^[\w.-]+\.\w+$/.test(file ?? "") && extra.length === 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const RELEASE_TAG = /^v?(\d+\.\d+\.\d+)(?:(a|b|rc)(\d+)|-(alpha|beta|rc)\.(\d+))?$/;
const LONG_STAGE = { a: "alpha", b: "beta", rc: "rc" } as const;
const SHORT_STAGE = { alpha: "a", beta: "b", rc: "rc" } as const;

/** Select the latest release carrying the exact installer for this product. */
export function selectRelease(
  body: unknown,
  names: NameForRelease,
  stableOnly: boolean,
): SelectedRelease | null {
  if (!Array.isArray(body)) throw new Error("Invalid Oteam Releases response");
  let latest: SelectedRelease | null = null;
  for (const entry of body) {
    if (!isRecord(entry) || entry.draft !== false || typeof entry.tag_name !== "string") continue;
    const tag = entry.tag_name;
    const match = RELEASE_TAG.exec(tag);
    if (!match || !parseVersion(tag) || !Array.isArray(entry.assets)) continue;
    const [, base, shortStage, pythonNumber, longStage, electronNumber] = match;
    if (!base) continue;
    const prerelease = Boolean(shortStage || longStage || entry.prerelease === true);
    if ((stableOnly && prerelease) || (latest && !isNewer(tag, latest.tag))) continue;

    const short = shortStage || SHORT_STAGE[longStage as keyof typeof SHORT_STAGE];
    const long = longStage || LONG_STAGE[shortStage as keyof typeof LONG_STAGE];
    const number = pythonNumber ?? electronNumber;
    const pythonVersion = short ? `${base}${short}${number}` : base;
    const electronVersion = long ? `${base}-${long}.${number}` : base;
    for (const name of names(pythonVersion, electronVersion)) {
      const url = `${DOWNLOAD_BASE}${tag}/${name}`;
      if (entry.assets.some((asset: unknown) =>
        isRecord(asset) && asset.state === "uploaded" &&
        asset.name === name && asset.browser_download_url === url
      )) {
        latest = { tag, asset: { name, ext: name.endsWith(".exe") ? "exe" : "dmg", url } };
        break;
      }
    }
  }
  return latest;
}
