const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const compiled = path.resolve("build/transition.js");
const digest = createHash("sha256")
  .update(readFileSync(compiled))
  .digest("hex");
const reviewed = readFileSync(path.join(__dirname, "reviewed.sha256"), "utf8");
assert.ok(reviewed.split(/\r?\n/).includes(digest + "  build/transition.js"));
const { apply, spec } = require(compiled);
const base = "http://127.0.0.1:" + Number(process.argv[2]);
const rows = [];
async function attempt(
  name,
  actor,
  state,
  confirmed,
  rev,
  expected,
  after,
  expectedRev,
) {
  let count = 0;
  let status = 0;
  const post = async (path, data) => {
    assert.equal(path, "/plans/withdraw");
    assert.deepEqual(data, { id: "fixture-plan", revision: rev });
    count++;
    const response = await fetch(base + path, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", "X-Fixture-Actor": actor },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(3000),
    });
    status = response.status;
    const json = await response.json();
    assert.deepEqual(json, { state: after, revision: expectedRev });
    if (!response.ok) throw new Error("HTTP " + status);
    return json.state;
  };
  const call = apply(state, confirmed, rev, "fixture-plan", post);
  if (expected === "denied")
    await assert.rejects(call, { message: spec.denied });
  else if (expected > 200)
    await assert.rejects(call, { message: "HTTP " + expected });
  else assert.equal(await call, after);
  assert.equal(status, typeof expected === "number" ? expected : 0);
  assert.equal(count, status === 0 ? 0 : 1);
  rows.push({
    name,
    requests: count,
    http: status || null,
    result: expected === "denied" ? spec.denied : after,
  });
}
(async () => {
  assert.equal(spec.initial, "审批中");
  assert.equal(spec.result, "已撤回");
  await attempt("cancel", "owner", spec.initial, false, 1, 0, spec.initial);
  await attempt("invalid local state", "owner", spec.result, true, 1, "denied");
  await attempt(
    "anonymous",
    "anonymous",
    spec.initial,
    true,
    1,
    403,
    spec.initial,
    1,
  );
  await attempt(
    "wrong owner",
    "other",
    spec.initial,
    true,
    1,
    403,
    spec.initial,
    1,
  );
  await attempt(
    "wrong revision",
    "owner",
    spec.initial,
    true,
    0,
    409,
    spec.initial,
    1,
  );
  await attempt(
    "authorized",
    "owner",
    spec.initial,
    true,
    1,
    200,
    spec.result,
    2,
  );
  await attempt(
    "duplicate stale revision",
    "owner",
    spec.initial,
    true,
    1,
    409,
    spec.result,
    2,
  );
  await attempt(
    "duplicate current revision",
    "owner",
    spec.initial,
    true,
    2,
    409,
    spec.result,
    2,
  );
  process.stdout.write(JSON.stringify(rows));
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
