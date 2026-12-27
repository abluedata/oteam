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
  const info = JSON.parse(readFileSync("android.json", "utf8"));
  const name = "Oteam-Phone-" + info.version + ".apk";
  const apk =
    process.env.OTEAM_SIGNED_APK ||
    join("../../android/phone-native/build/distributions", name);
  if (existsSync(apk)) {
    const data = readFileSync(apk);
    if (
      data.length !== info.size ||
      createHash("sha256").update(data).digest("hex") !== info.sha256
    )
      throw Error("APK does not match the reviewed android.json release");
    copyFileSync(apk, join(temp, name));
  } else if (
    process.argv.includes("--release") ||
    process.env.OTEAM_SIGNED_APK
  ) {
    throw Error(
      "Provide the signed APK using OTEAM_SIGNED_APK before deployment",
    );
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
