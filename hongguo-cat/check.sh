#!/bin/sh
# Run from the same Compose project used to start Liauto TV.
set -eu
docker compose "$@" exec -T player node --input-type=module <<'JS'
function stop(message) {
  console.error("红果短剧检查失败：" + message);
  process.exit(1);
}
if (!process.env.EMBY_URL) stop("缺少 EMBY_URL。当前播放器需要 Emby 登录。");
if (!process.env.DRAMA_URL) stop("播放器没有收到 DRAMA_URL。检查 .env 后用 docker compose up -d 更新容器。");
let endpoint;
try {
  endpoint = new URL("/api/call", process.env.DRAMA_URL);
  if (!["http:", "https:"].includes(endpoint.protocol)) throw Error();
} catch {
  stop("DRAMA_URL 需要完整的 HTTP 或 HTTPS 地址。");
}
try {
  const r = await fetch("http://127.0.0.1:" + (process.env.PORT || 8080) + "/api/session", {
    redirect: "error", signal: AbortSignal.timeout(5000)
  });
  if (!r.ok || !(await r.json()).drama) stop("播放器没有启用短剧入口。");
} catch {
  stop("播放器尚未就绪。稍后重试，或查看 player 日志。");
}
let response;
try {
  response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method: "FindTab", args: [""] }),
    redirect: "error", signal: AbortSignal.timeout(18000)
  });
} catch {
  stop("从 player 无法连接短剧猫。检查 shortdrama 状态、容器网络和 DRAMA_URL。");
}
if (!response.ok) stop("短剧猫接口返回 HTTP " + response.status + "。");
const result = await response.json().catch(() => null);
if (!result?.ok || !Array.isArray(result.data?.items)) stop("服务可达，但 FindTab 没有返回兼容的列表。请检查上游服务。");
const count = result.data.items.filter(item => /^\d{1,24}$/.test(item?.id)).length;
if (!count) stop("服务可达，但短剧列表为空。请检查上游服务或稍后重试。");
console.log("红果短剧入口已启用，首页返回 " + count + " 条记录。请登录播放器并试播一集。");
JS
