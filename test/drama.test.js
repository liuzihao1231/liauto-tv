import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { installEmby } from "../server/emby.js";

test("short dramas require a session, respect locks, and reject unrelated media URLs", async (t) => {
  const upstream = Fastify();
  const app = Fastify();
  const previous = process.env.DRAMA_URL;
  t.after(async () => {
    if (previous === undefined) delete process.env.DRAMA_URL;
    else process.env.DRAMA_URL = previous;
    await app.close();
    await upstream.close();
  });
  const series = "7709061438106504217";
  const episode = "7709763520513969177";
  const calls = [];
  upstream.post("/emby/Users/AuthenticateByName", async () => ({
    User: { Id: "user", Name: "测试" },
    AccessToken: "only-for-emby",
  }));
  upstream.post("/api/call", async (req) => {
    assert.equal(req.headers["x-emby-token"], undefined);
    const { method, args } = req.body;
    calls.push([method, args]);
    if (method === "Search") {
      const show = { id: series, title: "测试短剧", episodeCount: 2 };
      return { ok: true, data: { items: [show, show], cursor: "next", hasMore: true } };
    }
    if (method === "SeriesDetail")
      return {
        ok: true,
        data: {
          title: "测试短剧",
          episodes: [
            { videoId: episode, index: 1 },
            { videoId: "42", index: 2, locked: true },
          ],
        },
      };
    if (method === "PlayInfo")
      return {
        ok: true,
        data: { qualities: [{ name: "720p", url: "https://example.invalid/media/" + episode + "/720p" }] },
      };
    throw new Error("unexpected method");
  });
  const base = await upstream.listen({ port: 0, host: "127.0.0.1" });
  process.env.DRAMA_URL = base;
  installEmby(app, base);
  const login = async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/login",
      payload: { username: "demo", password: "pass" },
    });
    assert.equal(res.json().drama, true);
    return { cookie: res.headers["set-cookie"].split(";")[0] };
  };
  const items = "/api/drama/items";
  assert.equal((await app.inject(items)).statusCode, 401);
  const headers = await login();
  const page = await app.inject({
    url: items + "?search=" + encodeURIComponent("测试") + "&cursor=start",
    headers,
  });
  assert.equal(page.json().items.length, 1);
  assert.equal(page.json().cursor, "next");
  assert.deepEqual(calls[0], ["Search", ["测试", "start"]]);
  const details = await app.inject({ url: items + "?parent=" + series, headers });
  assert.equal(details.json().items[0].id, episode);
  const prepare = (who, video) =>
    app.inject({
      method: "POST",
      headers: who,
      payload: {},
      url: "/api/drama/" + series + "/" + video + "/prepare",
    });
  assert.equal((await prepare(await login(), episode)).statusCode, 403);
  assert.equal((await prepare(headers, "42")).statusCode, 403);
  assert.equal((await prepare(headers, episode)).statusCode, 502);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.at(-1), ["PlayInfo", [series, episode]]);
});
