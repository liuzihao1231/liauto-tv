import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import { lxSource, iqLink } from "../server/lx.js";
import { installTencent } from "../server/tencent.js";
const vid = "v_123456789",
  link = "https://www.iqiyi.com/" + vid + ".html";
const sample = "https://sample.inter.71edge.com/media.ts?private";
function fixture({ pay = 0, segment = sample, keys = "", redirect = false } = {}) {
  const calls = [];
  const lx = lxSource(async (url, opts) => {
    calls.push(url);
    assert.ok(!opts.headers.Cookie && !opts.headers.Authorization);
    if (url === link.replace("www.", "m."))
      return Response.json({ loadInfo: { videoUrl: url.slice(6), videoName: "示例", purchaseType: pay } });
    if (url.includes("/index.php?url="))
      return new Response(
        '<div data-public="1" data-code="iqiyi" data-player-page="page" data-video="' + link + '">',
      );
    if (url.endsWith("/public.php")) {
      const req = JSON.parse(opts.body);
      assert.equal(req.url, link);
      assert.equal(req.code, "iqiyi");
      return Response.json({
        success: true,
        url: "https://jx.lxyy.club/aibox-hls.php?ticket=secret",
        format: "hls",
      });
    }
    if (url.includes("/aibox-hls.php"))
      return new Response("#EXTM3U\n" + keys + "#EXTINF:5,\n" + segment + "\n#EXT-X-ENDLIST");
    if (url === sample)
      return redirect
        ? Response.redirect("https://127.0.0.1/")
        : new Response("data", { headers: { "Content-Type": "application/octet-stream" } });
    throw Error("Unexpected URL");
  });
  return { lx, calls };
}
test("iQIYI links strip sharing parameters, reject other origins, invalid IDs, non-free content and foreign segments", async () => {
  assert.equal(iqLink(link + "?secret=foo").vid, vid);
  assert.equal(iqLink(link.replace("www.", "m.")).vid, vid);
  for (const bad of [
    "https://example.org/" + vid + ".html",
    link.replace("www.", "user@www."),
    link.replace("https:", "file:"),
    link.replace("v_", "a_"),
  ])
    assert.equal(iqLink(bad), null);
  const { lx, calls } = fixture({ pay: 1 });
  await assert.rejects(lx.details({ vid }), { statusCode: 422 });
  assert.equal(calls.length, 1);
  for (const opts of [
    { segment: "https://127.0.0.1/file" },
    { segment: "https://cdn.tc.qq.com/file" },
    { segment: "https://x.inter.71edge.com.evil.example/a" },
    { keys: "#EXT-X-KEY:METHOD=AES-128,URI=abc\n" },
    { redirect: true },
  ]) {
    const f = fixture(opts);
    await assert.rejects(f.lx.prepare(vid, true), { statusCode: 422 });
    assert.equal(f.calls.length, opts.redirect ? 4 : 3);
  }
});
test("LX playlist, media and history are scoped by viewer and platform", async (t) => {
  const old = process.env.DRAMA_HISTORY_DIR,
    dir = await mkdtemp(join(tmpdir(), "lx-"));
  process.env.DRAMA_HISTORY_DIR = dir;
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.DRAMA_HISTORY_DIR;
    else process.env.DRAMA_HISTORY_DIR = old;
  });
  const users = { a: { uid: "family", account: { id: "a" } }, b: { uid: "family", account: { id: "b" } } };
  app.addHook("onRequest", async (req) => {
    req.member = req.headers.who;
    req.viewer = users[req.member];
  });
  const { lx, calls } = fixture();
  installTencent(app, {
    origin: "test",
    lx,
    source: { details: async ({ vid }) => ({ episodes: [vid], publicClip: false }) },
  });
  const get = (url, payload, who = "a") =>
    app.inject({ url: "/api/" + url, headers: { who }, method: payload ? "POST" : "GET", payload });
  assert.equal((await get("tencent/prepare", { vid: "12345678901", line: "lx" })).statusCode, 422);
  assert.equal((await get("iqiyi/prepare", { vid, line: "direct" })).statusCode, 400);
  assert.equal((await get("iqiyi/prepare", { vid }, "other")).statusCode, 403);
  assert.equal(calls.length, 0);
  const info = await get("iqiyi/prepare", { vid });
  assert.equal(info.statusCode, 200);
  const prefix = "iqiyi/play/" + info.json().txId + "/";
  assert.equal((await get(prefix + "media.m3u8", null, "b")).statusCode, 410);
  assert.equal((await get(prefix.replace("iqiyi", "tencent") + "media.m3u8")).statusCode, 410);
  const list = await get(prefix + "media.m3u8");
  assert.match(list.body, /segment\/0.ts/);
  assert.doesNotMatch(info.body + list.body, /private|ticket|secret|edge.com/);
  assert.equal((await get(prefix + "segment/0.ts")).body, "data");
  await get(prefix + "progress", { position: 2200, duration: 60000 });
  assert.equal((await get("iqiyi/items?view=resume")).json().items[0].position, 2200);
  assert.equal((await get("iqiyi/items?view=resume", null, "b")).json().items.length, 0);
  assert.equal((await get("tencent/items?view=resume")).json().items.length, 0);
});
