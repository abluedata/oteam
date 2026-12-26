// Python prepends a JSON literal named input. No agent-provided scripts.
const {op, session, origins, url, ref, value} = input;
const start = performance.now();
const name = "Oteam-" + session;
const result = {};
let stage = "connect";
try {
  if (op === "status") {
    result.ready = Array.isArray(await listTaskSpaces());
    result.origins = origins;
  } else {
    stage = "session";
    const task = op === "open" ? await createTaskSpace(name) : await useTaskSpace(name);
    result.session = session;
    if (op === "finish") {
      await task.finish({keep: []});
      result.finished = true;
    } else {
      const page = task.page("p1");
      const checkOrigin = async () => {
        stage = "origin";
        const current = new URL(await page.url());
        if (!["https:", "http:"].includes(current.protocol) ||
            !origins.includes(current.origin)) throw Error("origin");
      };
      if (op === "open") {
        stage = "navigate";
        if (!origins.includes(new URL(url).origin)) throw Error("origin");
        await page.goto(url);
      }
      await checkOrigin();
      if (op === "click" || op === "fill") {
        stage = op;
        if (op === "click") await page.click(ref);
        else await page.fill(ref, value);
        await checkOrigin();
      }
      result.action_ms = Math.round(performance.now() - start);
      if (op === "screenshot") {
        stage = op;
        await page.waitForLoadState();
        await checkOrigin();
        result.path = await page.screenshot({fullPage: true});
      } else {
        stage = "snapshot";
        const snapshot = String(await page.snapshot());
        await checkOrigin();
        result.snapshot = snapshot.slice(0, 16000);
        result.truncated = snapshot.length > 16000;
      }
    }
  }
  result.ok = true;
} catch {
  result.ok = false;
  result.error = stage;
}
result.browser_ms = Math.round(performance.now() - start);
console.log("EGO_RESULT " + JSON.stringify(result));
