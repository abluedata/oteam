import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const temp = mkdtempSync(join(tmpdir(), "oteam-phone-"));
try {
  execFileSync(process.execPath, ["../../scripts/build_phone.mjs", temp], {
    env: { ...process.env, OTEAM_CLOUD_ONLY: "1" },
    stdio: "inherit",
  });
  for (const [metadata, prefix, override, folder] of [
    [
      "android.json",
      "Oteam-Phone-",
      process.env.OTEAM_SIGNED_APK,
      "phone-native/build/distributions",
    ],
    [
      "mobile.json",
      "Oteam-Mobile-",
      process.env.OTEAM_MOBILE_APK,
      "android/app/build/distributions",
    ],
  ]) {
    const info = JSON.parse(readFileSync(metadata, "utf8"));
    const name = prefix + info.version + ".apk";
    const apk = override || join("../../android", folder, name);
    if (!existsSync(apk) && !override && !process.argv.includes("--release"))
      continue;
    const data = readFileSync(apk);
    if (
      data.length !== info.size ||
      createHash("sha256").update(data).digest("hex") !== info.sha256
    )
      throw Error("APK does not match " + metadata);
    copyFileSync(apk, join(temp, name));
  }
  mkdirSync("public", { recursive: true });
  const names = readdirSync(temp);
  if (readdirSync("public").some((name) => !names.includes(name)))
    throw Error("Unexpected public asset");
  for (const name of names)
    copyFileSync(join(temp, name), join("public", name));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
