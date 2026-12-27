// Check the public download and verified Android App Links. No stateful requests.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:8799";
const release = JSON.parse(
  readFileSync(new URL("./android.json", import.meta.url)),
);
const name = "/Oteam-Phone-" + release.version + ".apk";
const mobile = JSON.parse(
  readFileSync(new URL("./mobile.json", import.meta.url)),
);
const current = "/Oteam-Mobile-" + mobile.version + ".apk";
for (const [endpoint, filename, metadata] of [
  [name, name, release],
  [current, current, mobile],
  ["/android.apk", current, mobile],
]) {
  for (const method of ["HEAD", "GET"]) {
    const r = await fetch(origin + endpoint, { method, redirect: "error" });
    assert.equal(r.status, 200);
    assert.match(
      r.headers.get("content-type"),
      /^application\/vnd\.android\.package-archive/,
    );
    assert.equal(
      r.headers.get("content-disposition"),
      'attachment; filename="' + filename.slice(1) + '"',
    );
    if (method === "GET") {
      const bytes = new Uint8Array(await r.arrayBuffer());
      assert.equal(bytes.length, metadata.size);
      assert.equal(
        createHash("sha256").update(bytes).digest("hex"),
        metadata.sha256,
      );
    }
  }
}
const association = await fetch(origin + "/.well-known/assetlinks.json", {
  redirect: "error",
});
assert.equal(association.status, 200);
assert.match(association.headers.get("content-type"), /^application\/json/);
const [entry] = await association.json();
assert.equal(entry.target.package_name, "com.oteam.phone");
assert.deepEqual(entry.target.sha256_cert_fingerprints, [release.signer]);
const page = await (await fetch(origin + "/android")).text();
assert.ok(
  page.includes('class="download" href="' + current + '"') &&
    page.includes(mobile.sha256),
);
assert.ok(page.includes(name) && page.includes(release.sha256));
assert.equal((await fetch(origin + "/phone")).status, 200);
console.log(
  "Verified signed APK bytes, headers, association and Android download page",
);
