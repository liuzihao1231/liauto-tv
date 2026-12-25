import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import { installTencent } from "../server/tencent.js";
import { parseLink, readPlaylist, tencentSource, readChannel } from "../server/tencentSource.js";

const cid = "123456789012345",
  vid = "12345678901";
const base = "https://demo.v.smtcdns.com/test/index.m3u8?signature=secret";
const hls = "#EXTM3U\n#EXTINF:6,\nclip.ts?key=private\n#EXT-X-ENDLIST\n";
test("Tencent accepts only video IDs and recognized links, keeps media URLs off the screen", () => {
  assert.equal(parseLink("https://other.example/x/page/" + vid + ".html"), null);
  assert.deepEqual(parseLink("https://v.qq.com/x/cover/" + cid + "/" + vid + ".html?x=y"), { vid, cid });
  assert.equal(parseLink("https://v.qq.com@other.example/x/page/" + vid + ".html"), null);
  assert.equal(readPlaylist(hls.replace("clip.ts", "http://127.0.0.1/test"), base), null);
  assert.equal(
    readPlaylist(hls.replace("#EXTINF", '#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF'), base),
    null,
  );
  const list = readPlaylist(hls, base);
  assert.ok(!list.manifest.includes("private"));
  assert.equal(list.urls[0], "https://demo.v.smtcdns.com/test/clip.ts?key=private");
  assert.equal(
    readChannel(
      '{id:"' + cid + '",type:"focus",mzTitle:"片单",cutJumpUrl:"https://v.qq.com/x/cover/' + cid + '.html"}',
    )[0].name,
    "片单",
  );
});
test("Tencent media sessions, playlists and progress are scoped to the family member", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tencent-fixture-"));
  const old = process.env.DRAMA_HISTORY_DIR;
  process.env.DRAMA_HISTORY_DIR = dir;
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.DRAMA_HISTORY_DIR;
    else process.env.DRAMA_HISTORY_DIR = old;
  });
  const viewers = {
    a: { account: { id: "a" }, uid: "home" },
    b: { account: { id: "b" }, uid: "home" },
    another: { account: { id: "a" }, uid: "home" },
  };
  app.addHook("onRequest", async (req) => {
    req.viewer = viewers[req.headers.who];
    req.member = req.headers.member || req.viewer.account.id;
  });
  const source = tencentSource(
    async (url, opts) => {
      if (url.startsWith("https://m.v.qq.com/"))
        return new Response('<title>【腾讯视频】 公开课</title>{"drm":"0","video_ids":["' + vid + '"]}');
      if (url === base) return new Response(hls);
      if (url.includes("clip.ts"))
        return new Response("media", { headers: { "Content-Type": "video/MP2T" } });
      throw Error("unexpected url");
    },
    async () => [{ height: 720, url: base, hls: true }],
  );
  installTencent(app, { origin: "test", source });
  const send = (who, url, payload, member) =>
    app.inject({
      url: "/api/tencent/" + url,
      method: payload ? "POST" : "GET",
      payload,
      headers: member ? { who, member } : { who },
    });
  assert.equal((await send("a", "prepare", { cid, vid }, "b")).statusCode, 403);
  assert.equal((await send("a", "prepare", { cid, vid: "not-an-id" })).statusCode, 400);
  const prepared = await send("a", "prepare", { cid, vid });
  assert.equal(prepared.statusCode, 200);
  assert.doesNotMatch(prepared.body, /secret|private|smtcdns/);
  const prefix = "play/" + prepared.json().txId + "/";
  assert.equal((await send("b", prefix + "media.m3u8")).statusCode, 410);
  assert.equal((await send("another", prefix + "segment/0.ts")).statusCode, 410);
  assert.equal((await send("a", prefix + "segment/0.ts")).body, "media");
  assert.equal((await send("a", prefix + "segment/5.ts")).statusCode, 404);
  assert.equal((await send("a", prefix + "progress", { position: 2100, duration: 10000 })).statusCode, 200);
  assert.equal((await send("another", "items?view=resume")).json().items[0].position, 2100);
  assert.equal((await send("b", "items?view=resume")).json().items.length, 0);
});
test("Tencent does not follow a CDN redirect to an unrelated host", async () => {
  const seen = [];
  const source = tencentSource(
    async (url) => {
      seen.push(url);
      return Response.redirect("https://unrelated.example/list.m3u8");
    },
    async () => [{ height: 720, url: base, hls: true }],
  );
  await assert.rejects(source.prepare({ cid, vid }), (e) => e.statusCode === 422);
  assert.deepEqual(seen, [base]);
});

test("Only available free clips are listed or playable, without an external resolver", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "free-tx-"));
  const old = process.env.DRAMA_HISTORY_DIR;
  process.env.DRAMA_HISTORY_DIR = dir;
  const app = Fastify(),
    viewer = { account: { id: "guest" }, uid: "test" };
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.DRAMA_HISTORY_DIR;
    else process.env.DRAMA_HISTORY_DIR = old;
  });
  app.addHook("onRequest", async (req) => {
    req.member = "guest";
    req.viewer = viewer;
  });
  const locked = "v1234567890",
    broken = "b1234567890",
    calls = [];
  installTencent(app, {
    origin: "test",
    source: {
      channel: async () => [locked, broken, vid].map((clip) => ({ clip })),
      details: async ({ vid }) => ({ name: vid, publicClip: vid !== locked }),
      prepare: async ({ vid }) => {
        calls.push(vid);
        if (vid === broken) throw Error("missing");
        return { ext: "mp4", quality: 720, urls: ["private"] };
      },
    },
  });
  const get = async () => app.inject("/api/tencent/items?view=clips");
  const list = await get();
  assert.deepEqual(
    list.json().items.map((i) => i.vid),
    [vid],
  );
  assert.doesNotMatch(list.body, /private/);
  const play = (payload) => app.inject({ method: "POST", url: "/api/tencent/prepare", payload });
  assert.equal((await play({ vid: locked })).statusCode, 422);
  assert.equal((await play({ vid, line: "lx" })).statusCode, 400);
  assert.equal((await play({ vid })).statusCode, 200);
  assert.deepEqual(calls.sort(), [broken, vid].sort());
  assert.equal((await app.inject("/api/iqiyi/items")).statusCode, 404);
});
