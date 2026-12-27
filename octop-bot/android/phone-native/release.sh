#!/bin/sh
# Build a signed app. Does not change Worker metadata or publish anything.
set -eu
umask 077
cd "$(dirname "$0")"
: "${ANDROID_HOME:?Set ANDROID_HOME to an Android SDK with platform and build-tools 35}"
tools="$ANDROID_HOME/build-tools/35.0.0"
keys="${OTEAM_SIGNING_DIR:-$HOME/Library/Application Support/Oteam-Signing/com.oteam.phone}"
test -s "$keys/release.p12" && test -s "$keys/password" || {
  echo "The existing com.oteam.phone signing identity is required." >&2
  exit 1
}
./gradlew --console=plain testReleaseUnitTest lintRelease assembleRelease
release=build/outputs/apk/release
version=$(node -p "require('./$release/output-metadata.json').elements[0].versionName")
mkdir -p build/distributions
temp=$(mktemp -d build/distributions/sign.XXXXXXXX)
trap 'rm -rf "$temp"' EXIT
name="Oteam-Phone-$version.apk"
"$tools/apksigner" sign --ks "$keys/release.p12" --ks-key-alias oteam \
  --ks-pass "file:$keys/password" --v4-signing-enabled false --out "$temp/$name" \
  "$release/Oteam-Phone-release-unsigned.apk"
"$tools/zipalign" -c -p 4 "$temp/$name"
"$tools/apksigner" verify --verbose --print-certs "$temp/$name" > "$temp/verify"
node --input-type=module - "$version" "$temp/$name" "$temp/verify" <<'JS'
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const [version,apk,report] = process.argv.slice(2);
const expected = JSON.parse(readFileSync("../../deploy/phone-worker/android.json"));
const signer = readFileSync(report,"utf8").match(/Signer #1 certificate SHA-256 digest: ([a-f0-9]+)/)?.[1];
if (signer !== expected.signer.replaceAll(":","").toLowerCase()) throw Error("Unexpected signer");
const bytes = readFileSync(apk);
console.log(JSON.stringify({version,size:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),signer:expected.signer}, null, 2));
JS
if [ -e "build/distributions/$name" ]; then
  cmp "build/distributions/$name" "$temp/$name" || {
    echo "Keep the original release and increment the version for a new binary." >&2
    exit 1
  }
else
  mv "$temp/$name" "build/distributions/$name"
fi
