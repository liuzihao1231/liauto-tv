import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, readdir, readFile, writeFile } from "node:fs/promises";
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
  installTencent(app, { origin: "test", createSource: () => source });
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
    createSource: () => ({
      channel: async () => [locked, broken, vid].map((clip) => ({ clip })),
      details: async ({ vid }) => ({ name: vid, publicClip: vid !== locked }),
      prepare: async ({ vid }) => {
        calls.push(vid);
        if (vid === broken) throw Error("missing");
        return { ext: "mp4", quality: 720, urls: ["private"] };
      },
    }),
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

test("Tencent concurrent probes and playback URLs never cross viewers or a reused viewer's membership", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const viewers = {
    a: { account: { id: "a" }, uid: "home" },
    b: { account: { id: "b" }, uid: "home" },
    other: { account: { id: "a" }, uid: "home" },
  };
  app.addHook("onRequest", async (req) => {
    req.viewer = viewers[req.headers.who];
    req.member = req.viewer.account.id;
  });
  let sources = 0,
    probes = 0;
  installTencent(app, {
    origin: "test",
    createSource() {
      const id = ++sources;
      return {
        details: async () => ({ name: "demo", publicClip: true }),
        prepare: async () => {
          probes++;
          return { ext: "mp4", urls: [id] };
        },
        stream: ([url]) => ({ url, id }),
      };
    },
  });
  const play = async (who) => {
    const result = await app.inject({
      method: "POST",
      url: "/api/tencent/prepare",
      headers: { who },
      payload: { vid },
    });
    assert.equal(result.statusCode, 200);
    return result.json().libmediaUrl;
  };
  const stream = (who, url) => app.inject({ url, headers: { who } });
  const urls = await Promise.all(["a", "a", "b", "other"].map(play));
  assert.equal(probes, 3);
  const received = await Promise.all(
    urls.map(async (url, i) => {
      const result = await stream(["a", "a", "b", "other"][i], url);
      assert.equal(result.statusCode, 200);
      const data = result.json();
      assert.equal(data.id, data.url);
      return data.id;
    }),
  );
  assert.equal(received[0], received[1]);
  assert.equal(new Set(received).size, 3);
  viewers.a.account.id = "b";
  assert.equal((await stream("a", urls[0])).statusCode, 410);
  await play("a");
  viewers.a.account.id = "a";
  assert.equal((await stream("a", urls[0])).statusCode, 410);
  await play("a");
  assert.equal(probes, 5);
});

test("Tencent has no working QR or cookie input without a provider", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  app.addHook("onRequest", async (req) => {
    req.viewer = { uid: "home", account: { id: "a" } };
    req.member = "a";
  });
  installTencent(app, { origin: "test" });
  assert.deepEqual((await app.inject("/api/tencent/account")).json(), { enabled: false });
  for (const path of ["qr", "poll", "unbind", "cookies"]) {
    assert.equal(
      (await app.inject({ method: "POST", url: "/api/tencent/" + path, payload: {} })).statusCode,
      404,
    );
  }
});

test("Tencent simulated grants survive restart, bind only one member and invalidate cached playback on unlink", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tx-grants-"));
  const old = process.env.DRAMA_HISTORY_DIR;
  process.env.DRAMA_HISTORY_DIR = dir;
  const key = randomBytes(32);
  const viewers = {
    a: { sid: "one", uid: "home", account: { id: "a" } },
    b: { sid: "two", uid: "home", account: { id: "b" } },
    other: { sid: "three", uid: "home", account: { id: "a" } },
  };
  let app,
    count = 0;
  const used = [];
  const provider = {
    qr: async () => ({ url: "https://example.org/demo", nonce: ++count }),
    poll: async ({ nonce }) => ({
      state: "bound",
      name: "mock-" + nonce,
      mid: nonce,
      jar: { demo: "private-" + nonce },
    }),
  };
  const createSource = (jar) => ({
    details: async () => ({ name: "demo", publicClip: true }),
    prepare: async () => {
      used.push(jar?.demo || "guest");
      return { ext: "mp4", urls: [] };
    },
  });
  async function start() {
    await app?.close();
    app = Fastify();
    app.addHook("onRequest", async (req) => {
      req.viewer = viewers[req.headers.who];
      req.member = req.headers.member || req.viewer.account.id;
    });
    installTencent(app, { origin: "test", createSource, authorization: { key, provider, createSource } });
  }
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.DRAMA_HISTORY_DIR;
    else process.env.DRAMA_HISTORY_DIR = old;
  });
  await start();
  const send = (who, path, payload, member) =>
    app.inject({
      method: payload ? "POST" : "GET",
      url: "/api/tencent/" + path,
      payload,
      headers: member ? { who, member } : { who },
    });
  const prepare = async (who) => {
    const result = await send(who, "prepare", { vid });
    assert.equal(result.statusCode, 200);
    assert.doesNotMatch(result.body, /private-/);
    return "play/" + result.json().txId + "/progress";
  };
  const oldPlay = await prepare("a");
  const progress = { position: 111, duration: 1000 };
  await send("a", oldPlay, progress);
  const { id } = (await send("a", "qr", {})).json();
  for (const who of ["b", "other"]) assert.equal((await send(who, "poll", { id })).statusCode, 410);
  const a = await send("a", "poll", { id, jar: { demo: "bad" } });
  assert.deepEqual(a.json(), { state: "bound", name: "mock-1" });
  assert.equal(a.headers["set-cookie"], undefined);
  assert.equal((await send("a", "poll", { id })).statusCode, 410);
  assert.equal((await send("a", oldPlay, progress)).statusCode, 410);
  assert.equal((await send("b", "account")).json().name, null);
  const second = (await send("b", "qr", {})).json();
  await send("b", "poll", { id: second.id });
  await prepare("a");
  await prepare("b");
  assert.deepEqual(used, ["guest", "private-1", "private-2"]);
  const folder = join(dir, "tencent-accounts");
  const files = await readdir(folder);
  assert.equal(files.length, 2);
  const raw = await Promise.all(files.map((f) => readFile(join(folder, f), "utf8")));
  for (const text of raw) assert.doesNotMatch(text, /mock-|private-|demo/);
  await start();
  assert.deepEqual((await send("other", "account")).json(), { name: "mock-1" });
  assert.equal((await send("a", "account", undefined, "b")).statusCode, 403);
  const active = await prepare("a");
  assert.equal(used.at(-1), "private-1");
  assert.equal((await send("other", "unbind", {})).statusCode, 200);
  assert.equal((await send("a", active, progress)).statusCode, 410);
  assert.equal((await send("b", "account")).json().name, "mock-2");
  const replay = await send("a", "prepare", { vid });
  assert.equal(replay.json().position, 111);
  assert.equal(used.at(-1), "guest");
  const pending = (await send("a", "qr", {})).json();
  await send("a", "cancel", { id: pending.id });
  assert.equal((await send("a", "poll", { id: pending.id })).statusCode, 410);
  for (const [i, file] of files.entries()) await writeFile(join(folder, file), raw[1 - i]);
  for (const who of ["a", "b"]) assert.equal((await send(who, "account")).statusCode, 409);
});

test("Three viewers can queue separate clip batches with no more than three active resolvers", async () => {
  const started = [],
    jobs = [];
  let active = 0,
    peak = 0;
  for (let i = 0; i < 9; i++) {
    const source = tencentSource(
      async () => new Response("data", { headers: { "Content-Type": "video/mp4" } }),
      async () => {
        started.push(i);
        peak = Math.max(peak, ++active);
        await new Promise((done) => setImmediate(done));
        active--;
        if (i === 0) throw new Error("one failed clip");
        return [{ height: 720, url: "https://demo.v.smtcdns.com/" + i + ".mp4" }];
      },
    );
    jobs.push(source.prepare({ vid }));
  }
  const all = Promise.allSettled(jobs);
  await assert.rejects(tencentSource().prepare({ vid }), (err) => err.statusCode === 429);
  const done = await all;
  assert.equal(peak, 3);
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(done[0].status, "rejected");
  for (let i = 1; i < 9; i++)
    assert.deepEqual(done[i].value.urls, ["https://demo.v.smtcdns.com/" + i + ".mp4"]);
});
