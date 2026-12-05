import assert from "node:assert/strict";
import { test } from "node:test";

import { isNewer } from "../supervisor/version";
import { isValidAssetUrl, platformInstallerNames, selectRelease } from "./update-coordinator";

const releasesUrl = "https://github.com/abluedata/oteam/releases/download";
const mac = platformInstallerNames("darwin", "arm64", false)!;
const win = platformInstallerNames("win32", "x64", false)!;
const bot = platformInstallerNames("win32", "x64", true)!;

function release(tag_name: string, names: string[], prerelease = false) {
  return {
    tag_name,
    draft: false,
    prerelease,
    assets: names.map((name) => ({
      name,
      state: "uploaded",
      browser_download_url: `${releasesUrl}/${tag_name}/${name}`,
    })),
  };
}

test("current desktop selects the highest supported release on the requested channel", () => {
  const stable = release("v1.0.2", ["Octop-desktop-darwin-arm64-1.0.2.dmg"]);
  const beta = release("v1.0.3b9", ["Octop-desktop-darwin-arm64-1.0.3b9.dmg"]);
  const nextBeta = release("v1.0.3b10", ["Octop-desktop-darwin-arm64-1.0.3b10.dmg"]);
  const gitHubBeta = release("v1.0.4", ["Octop-desktop-darwin-arm64-1.0.4.dmg"], true);
  const intelOnly = release("v1.0.5", ["Octop-desktop-darwin-amd64-1.0.5.dmg"]);
  assert.equal(selectRelease([beta, stable, nextBeta, gitHubBeta, intelOnly], mac, true)?.tag, "v1.0.2");
  assert.equal(selectRelease([beta, stable, nextBeta], mac, false)?.tag, "v1.0.3b10");
  assert.equal(selectRelease([beta, stable, gitHubBeta], mac, false)?.tag, "v1.0.4");
});

test("the standalone bot installer and full Windows installer are selected independently", () => {
  const tag = "v1.0.3b7";
  const botName = "Octop-Bot-Setup-1.0.3-beta.7-x64.exe";
  const fullName = "Octop-desktop-windows-amd64-1.0.3b7.exe";
  const entry = release(tag, [fullName, botName, "Octop-Bot-1.0.3-beta.7-x64.zip"]);
  const selectedBot = selectRelease([entry], bot, false);
  assert.equal(selectedBot?.asset.name, botName);
  assert.equal(selectRelease([entry], win, false)?.asset.name, fullName);
  assert.equal(isNewer(selectedBot!.tag, "1.0.3-beta.7"), false);
  assert.equal(isNewer(selectedBot!.tag, "1.0.3-beta.8"), false);
  assert.equal(selectRelease([release(tag, [fullName])], bot, false), null);
  assert.equal(selectRelease([release(tag, [botName])], win, false), null);
  assert.equal(platformInstallerNames("win32", "arm64", true), null);
});

test("full desktop matches native CI and local builder architecture names", () => {
  const armWin = platformInstallerNames("win32", "arm64", false)!;
  const intelMac = platformInstallerNames("darwin", "x64", false)!;
  const assets = release("v1.2.3", [
    "Octop-desktop-win-arm64-1.2.3.exe",
    "Octop-desktop-mac-x64-1.2.3.dmg",
  ]);
  assert.equal(selectRelease([assets], armWin, true)?.asset.ext, "exe");
  assert.equal(selectRelease([assets], intelMac, true)?.asset.ext, "dmg");
  assert.equal(platformInstallerNames("linux", "x64", false), null);
});

test("only published Oteam installer assets are accepted", () => {
  const name = "Octop-desktop-darwin-arm64-1.2.3.dmg";
  const entry = release("v1.2.3", [name]);
  const draft = { ...entry, draft: true };
  const foreign = release("v1.2.3", [name]);
  foreign.assets[0]!.browser_download_url = `https://github.com/other/oteam/releases/download/v1.2.3/${name}`;
  const pending = release("v1.2.3", [name]);
  pending.assets[0]!.state = "new";
  assert.equal(selectRelease([draft, foreign, pending], mac, true), null);
  assert.equal(selectRelease([], mac, true), null);
  assert.throws(() => selectRelease({}, mac, true), /invalid Oteam Releases/i);
});

test("installer URL validation is scoped to the Oteam release", () => {
  assert.equal(isValidAssetUrl(`${releasesUrl}/v1.2.3/a.dmg`), true);
  assert.equal(isValidAssetUrl(`${releasesUrl}/v1.2.3/a.dmg?url=x`), false);
  assert.equal(isValidAssetUrl("https://github.com/other/oteam/releases/download/v1.2.3/a.dmg"), false);
  assert.equal(isValidAssetUrl("http://github.com/abluedata/oteam/releases/download/v1.2.3/a.dmg"), false);
});
