import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { segmentIndex } from "../server/dash.js";
import { biliClient } from "../server/biliClient.js";
import { installBili } from "../server/bili.js";

function index(version = 0) {
  const n = version ? 40 : 32;
  const bytes = Buffer.alloc(n + 12);
  bytes.writeUInt32BE(bytes.length);
  bytes.write("sidx", 4);
  bytes[8] = version;
  bytes.writeUInt32BE(48000, 16);
  bytes.writeUInt32BE(2, n - 8);
  bytes.writeUInt16BE(1, n - 2);
  bytes.writeUInt32BE(5, n);
  bytes.writeUInt32BE(96000, n + 4);
  return bytes;
}
test("SIDX versions handle offsets and reject nested, truncated and invalid ranges", () => {
  for (const version of [0, 1]) {
    const bytes = index(version);
    assert.deepEqual(segmentIndex(bytes, 99), {
      timescale: 48000,
      segments: [{ from: 102, to: 106, duration: 96000 }],
    });
    assert.throws(() => segmentIndex(bytes.subarray(0, 20), 99));
    bytes.writeUInt32BE(0x80000000, bytes.length - 12);
    assert.throws(() => segmentIndex(bytes, 99));
    bytes.writeUInt32BE(0, 16);
    assert.throws(() => segmentIndex(bytes, 99));
  }
});
test("DASH keeps signed URLs private, respects account locks, renews expired CDN links and falls back to MP4", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "dash-test-"));
  const old = process.env.DRAMA_HISTORY_DIR;
  process.env.DRAMA_HISTORY_DIR = dir;
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.DRAMA_HISTORY_DIR;
    else process.env.DRAMA_HISTORY_DIR = old;
  });
  const bvid = "BV1234567890";
  const viewer = { sid: "a", uid: "1", account: { id: "me" } };
  app.addHook("onRequest", async (req) => {
    req.viewer = viewer;
    req.member = req.headers.member || "me";
  });
  let generation = 0,
    broken = false;
  const json = (data) => Response.json({ code: 0, data });
  const track = (id, codecs) => ({
    id,
    codecs,
    bandwidth: 1000,
    height: 720,
    width: 1280,
    base_url: "https://cdn.bilivideo.com/" + id + "?private=" + generation,
    segment_base: { initialization: "0-11", index_range: "12-55" },
  });
  const client = biliClient(async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === "www.bilibili.com")
      return new Response("home", { headers: { "set-cookie": "buvid3=secret" } });
    if (u.pathname.endsWith("/view")) return json({ bvid, title: "demo", pages: [{ page: 1, cid: 2 }] });
    if (u.pathname.endsWith("/playurl")) {
      if (u.searchParams.get("fnval") === "1")
        return json({ format: "mp4", quality: 16, durl: [{ url: "https://cdn.bilivideo.com/demo.mp4" }] });
      generation++;
      return json({
        timelength: 2000,
        accept_quality: [80, 64],
        accept_description: ["1080P", "720P"],
        dash: {
          video: [track(120, "hvc1.test"), track(80, "avc1.640028"), track(64, "avc1.640028")],
          audio: [track(1, "mp4a.40.2")],
        },
      });
    }
    assert.equal(opts.headers.Cookie, undefined);
    assert.equal(u.hostname, "cdn.bilivideo.com");
    const range = opts.headers.Range;
    if (range === "bytes=58-62" && u.searchParams.get("private") === "1")
      return new Response("expired", { status: 403 });
    if (broken) return new Response("ignored");
    const bytes =
      range === "bytes=12-55" ? index() : range === "bytes=0-11" ? Buffer.alloc(12) : Buffer.from("media");
    return new Response(bytes, {
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "content-range": range.replace("=", " ") + "/63",
        "content-length": String(bytes.length),
      },
    });
  });
  installBili(app, { key: Buffer.alloc(32), origin: "test", client });
  const start = async (mp4Only = false) =>
    (
      await app.inject({ method: "POST", url: "/api/bili/prepare", payload: { bvid, quality: 64, mp4Only } })
    ).json();
  const result = await start();
  assert.equal(result.ext, "mpd");
  assert.equal(result.quality, 64);
  assert.deepEqual(
    result.qualities.map((q) => q.id),
    [80, 64],
  );
  const path = result.libmediaUrl.replace("stream.mpd", "");
  assert.equal(
    (await app.inject({ url: path + "stream.mpd", headers: { member: "someone" } })).statusCode,
    403,
  );
  const mpd = (await app.inject(result.libmediaUrl)).body;
  assert.match(mpd, /video\/\$Number\$/);
  assert.match(mpd, /audio\/\$Number\$/);
  assert.doesNotMatch(JSON.stringify(result) + mpd, /bilivideo|private=|secret/);
  assert.equal((await app.inject(path + "audio/0.m4s")).rawPayload.length, 12);
  assert.equal((await app.inject(path + "video/1.m4s")).body, "media");
  assert.equal(generation, 2);
  assert.equal((await app.inject(path + "video/2.m4s")).statusCode, 404);
  assert.equal((await app.inject(path + "other/0.m4s")).statusCode, 404);
  assert.equal((await start(true)).ext, "mp4");
  assert.equal(generation, 2);
  broken = true;
  assert.equal((await start()).ext, "mp4");
});
