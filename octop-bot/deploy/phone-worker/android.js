import release from "./android.json";

const file = "Oteam-Phone-" + release.version + ".apk";
const page = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Oteam 互联 · Android 下载</title>
<link rel="icon" href="/pwa-192.png">
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f8fc;color:#17223d;font:16px/1.7 system-ui,sans-serif}
main{max-width:530px;margin:6vh auto;padding:24px}
header{display:flex;align-items:center;gap:10px;font-size:23px;font-weight:700}
img{border-radius:11px}h1{margin:36px 0 2px;font-size:30px;line-height:1.4}
p{color:#53627a;margin:12px 0}strong{font-weight:600}a{color:#4254df}
a.download{display:block;background:#4254df;text-align:center;color:white;font-weight:650;text-decoration:none;padding:14px;border-radius:14px;margin:28px 0 8px}
small{display:block;text-align:center;color:#53627a}
section{background:white;border:1px solid #dde4f0;padding:20px;margin:26px 0 18px;border-radius:18px}
ol{margin:12px 0 0;padding-left:22px}li+li{margin-top:8px}
code{display:block;overflow-wrap:anywhere;user-select:all;font-size:13px;color:#53627a}
summary{cursor:pointer;font-size:14px;color:#53627a}
</style></head><body><main>
<header><img src="/pwa-192.png" width="38" height="38" alt="">Oteam</header>
<h1>Oteam 互联</h1><p>用安卓手机查看电脑上的任务，接收进度更新，随时补充要求或叫停任务。</p>
<a class="download" href="/${file}" download>下载 Android 安装包</a>
<small>v${release.version} · ${(release.size / 1048576).toFixed(
  2,
)} MiB · Android 8.0 及以上</small>
<section><strong>安装后如何配对</strong><ol>
<li>在电脑的「手机管理」中允许跨网连接，选择任务并生成一次性邀请码。</li>
<li>打开「Oteam 互联」，扫描电脑上的二维码或粘贴完整邀请链接。</li>
<li>核对两端的六位校验码、设备名称和任务范围，在电脑上允许连接。</li>
</ol></section>
<p>仅在扫码时需要相机权限。测试时请保持电脑在线。也可以<a href="/phone">使用手机网页版</a>。</p>
<details><summary>核对安装包 SHA-256</summary><code>${
  release.sha256
}</code></details>
</main></body></html>`;

export async function android(req, env, path) {
  if (path === "/" + file || path === "/android.apk") {
    const url = new URL(req.url);
    url.pathname = "/" + file;
    const res = await env.ASSETS.fetch(
      new Request(url, { method: req.method, headers: req.headers }),
    );
    if (res.status !== 200 && res.status !== 206) return res;
    const headers = new Headers(res.headers);
    headers.set("Content-Type", "application/vnd.android.package-archive");
    headers.set("Content-Disposition", 'attachment; filename="' + file + '"');
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "public, max-age=300");
    return new Response(res.body, { status: res.status, headers });
  }
  if (path !== "/android" && path !== "/.well-known/assetlinks.json")
    return null;
  const landing = path === "/android";
  const content = landing
    ? page
    : JSON.stringify([
        {
          relation: ["delegate_permission/common.handle_all_urls"],
          target: {
            namespace: "android_app",
            package_name: "com.oteam.phone",
            sha256_cert_fingerprints: [release.signer],
          },
        },
      ]);
  return new Response(req.method === "HEAD" ? null : content, {
    headers: {
      "Content-Type": landing ? "text/html; charset=utf-8" : "application/json",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=120",
      "Referrer-Policy": "no-referrer",
    },
  });
}
