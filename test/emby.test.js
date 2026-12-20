import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { installEmby, rewritePlaylist } from "../server/emby.js";

test("playlist never returns upstream query parameters and rejects other destinations", () => {
  const play = { key: "abc" };
  const root = "http://example.test/emby/videos/10/main.m3u8";
  const text = rewritePlaylist("#EXTM3U\nhls1/main/12.ts?api_key=secret&VideoCodec=h264", root, play);
  assert.equal(text, "#EXTM3U\n/api/emby/play/abc/segment/0.ts");
  assert.equal(play.segments[0].search, "?VideoCodec=h264");
  for (const ref of ["//elsewhere.test/1.ts", "../9/1.ts", "https://example.test/1.ts"])
    assert.throws(() => rewritePlaylist("#EXTM3U\n" + ref, root, play));
});

test("requires login, isolates sessions, maps browsing, streams and playback reports", async (t) => {
  const upstream = Fastify();
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await upstream.close();
  });
  let reported;
  upstream.post("/emby/Users/AuthenticateByName", async (req, reply) => {
    if (req.body.Pw !== "pass") return reply.code(401).send();
    return {
      AccessToken: "private-token",
      User: { Id: "user-" + req.body.Username, Name: req.body.Username },
    };
  });
  upstream.get("/emby/Users/user-demo/Items", async (req) => {
    assert.equal(req.headers["x-emby-token"], "private-token");
    assert.equal(req.query.SearchTerm, "春");
    return {
      Items: [
        {
          Id: "10",
          Name: "春天",
          Type: "Movie",
          UserData: { PlaybackPositionTicks: 10000000 },
          Path: "/private",
        },
      ],
    };
  });
  upstream.get("/emby/Users/user-demo/Items/10", async () => ({
    Id: "10",
    MediaType: "Video",
    MediaSources: [{ Id: "src", Container: "mp4", MediaStreams: [{ Type: "Video", Codec: "h264" }] }],
  }));
  upstream.get("/emby/Videos/10/stream", async (req, reply) => {
    assert.equal(req.headers.range, "bytes=0-2");
    assert.equal(req.query.MediaSourceId, "src");
    return reply.code(206).header("Content-Range", "bytes 0-2/200").send(Buffer.from("abc"));
  });
  upstream.get("/emby/Videos/10/main.m3u8", async () => "#EXTM3U\nhls1/main/1.ts?api_key=private-token");
  upstream.get("/emby/Videos/10/hls1/main/1.ts", async () => Buffer.from("chunk"));
  upstream.post("/emby/Sessions/Playing/Progress", async (req, reply) => {
    reported = req.body;
    return reply.code(204).send();
  });
  upstream.post("/emby/Sessions/Logout", async (_, reply) => reply.code(204).send());
  installEmby(app, await upstream.listen({ port: 0, host: "127.0.0.1" }));
  app.get("/hls/*", async () => "sample");
  app.get("/cache/*", async () => "sample");
  app.get("/api/videos", async () => []);
  for (const url of ["/api/videos", "/hls/1", "/cache/1", "/api/emby/items", "/api/emby/image/2"])
    assert.equal((await app.inject(url)).statusCode, 401);
  const post = (url, payload = {}, cookie = "") =>
    app.inject({ method: "POST", url, payload, headers: { cookie } });
  const login = async (username, password = "pass") => post("/api/login", { username, password });
  assert.equal((await login("demo", "wrong")).statusCode, 401);
  const result = await login("demo");
  assert.equal(result.statusCode, 200);
  assert(!result.body.includes("private-token"));
  const cookie = result.headers["set-cookie"].split(";")[0];
  const get = (url, c = cookie) => app.inject({ url, headers: { cookie: c } });
  assert.equal((await get("/hls/1")).statusCode, 403);
  const list = await get("/api/emby/items?search=%E6%98%A5");
  assert.equal(list.json().items[0].position, 1000);
  assert(!list.body.includes("/private"));
  const data = (await post("/api/emby/prepare/10", {}, cookie)).json();
  assert.equal(data.mode, "direct");
  const other = (await login("other")).headers["set-cookie"].split(";")[0];
  assert.equal((await get(data.libmediaUrl, other)).statusCode, 404);
  const stream = await app.inject({ url: data.libmediaUrl, headers: { cookie, range: "bytes=0-2" } });
  assert.equal(stream.statusCode, 206);
  assert.equal(stream.body, "abc");
  const hls = (await post("/api/emby/prepare/10", { mode: "hls" }, cookie)).json();
  const manifest = await get(hls.libmediaUrl);
  assert(!manifest.body.includes("private-token"));
  assert.equal((await get(manifest.body.split("\n")[1])).body, "chunk");
  await post("/api/emby/play/" + hls.playId + "/report", { event: "progress", position: 3200 }, cookie);
  assert.equal(reported.PositionTicks, 32000000);
  await post("/api/logout", {}, cookie);
  assert.equal((await get(data.libmediaUrl)).statusCode, 401);
});

test("prioritizes simplified Chinese subtitles, supports switching and disabling", async (t) => {
  const u = Fastify(),
    app = Fastify();
  t.after(async () => {
    await app.close();
    await u.close();
  });
  u.post("/emby/Users/AuthenticateByName", async () => ({
    AccessToken: "test",
    User: { Id: "u", Name: "测试" },
  }));
  u.get("/emby/Users/u/Items/20", async () => ({
    Id: "20",
    MediaType: "Video",
    MediaSources: [
      {
        Id: "20",
        Container: "mp4",
        MediaStreams: [
          { Type: "Video", Codec: "h264" },
          { Type: "Subtitle", Index: 2, Language: "eng", IsDefault: true },
          { Type: "Subtitle", Index: 4, Language: "chi", DisplayTitle: "简体中文", IsExternal: true },
        ],
      },
    ],
  }));
  let query;
  u.get("/emby/Videos/20/main.m3u8", async (req) => {
    query = req.query;
    return "#EXTM3U\nhls1/main/1.ts";
  });
  installEmby(app, await u.listen({ port: 0, host: "127.0.0.1" }));
  const login = await app.inject({
    url: "/api/login",
    method: "POST",
    payload: { username: "demo", password: "test" },
  });
  const headers = { cookie: login.headers["set-cookie"].split(";")[0] };
  for (const [payload, index] of [
    [{}, 4],
    [{ subtitle: 2 }, 2],
    [{ subtitle: -1 }, -1],
  ]) {
    const r = await app.inject({ url: "/api/emby/prepare/20", method: "POST", payload, headers });
    const d = r.json();
    assert.equal(d.subtitle, index);
    if (index === -1) {
      assert.equal(d.mode, "direct");
      continue;
    }
    await app.inject({ url: d.libmediaUrl, headers });
    assert.equal(query.SubtitleStreamIndex, String(index));
    assert.equal(query.SubtitleMethod, "Encode");
  }
});
