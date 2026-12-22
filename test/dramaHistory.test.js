import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { installEmby } from "../server/emby.js";
import { dramaHistory } from "../server/dramaHistory.js";

test("short drama resume follows the authenticated account and advances only on completion", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "liauto-history-"));
  const upstream = Fastify();
  const previous = { DRAMA_URL: process.env.DRAMA_URL, DRAMA_HISTORY_DIR: process.env.DRAMA_HISTORY_DIR };
  let app;
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await app?.close();
    await upstream.close();
    await rm(root, { recursive: true, force: true });
  });
  upstream.post("/emby/Users/AuthenticateByName", async ({ body }) => ({
    User: { Id: body.Username, Name: body.Username },
    AccessToken: "demo",
  }));
  upstream.post("/api/call", async () => ({
    ok: true,
    data: {
      title: "测试短剧",
      cover: "https://example.invalid/not-a-cover",
      episodes: [{ videoId: "11" }, { videoId: "12" }, { videoId: "13", locked: true }],
    },
  }));
  const base = await upstream.listen({ port: 0, host: "127.0.0.1" });
  process.env.DRAMA_URL = base;
  process.env.DRAMA_HISTORY_DIR = root;
  const start = () => {
    app = Fastify();
    installEmby(app, base);
  };
  start();
  async function login(username) {
    const res = await app.inject({
      method: "POST",
      url: "/api/login",
      payload: { username, password: "demo" },
    });
    return { cookie: res.headers["set-cookie"].split(";")[0] };
  }
  const resume = "/api/drama/resume";
  const list = async (headers) => (await app.inject({ url: resume, headers })).json().items;
  const details = (headers) => app.inject({ url: "/api/drama/items?parent=99", headers });
  const save = (headers, id, position, ended = false) =>
    app.inject({
      method: "POST",
      url: "/api/drama/99/" + id + "/progress",
      headers,
      payload: { position, duration: 60000, ended },
    });
  assert.equal((await app.inject(resume)).statusCode, 401);
  const first = await login("first");
  assert.equal((await save(first, "11", 23000)).statusCode, 403);
  await details(first);
  assert.equal((await save(first, "13", 100)).statusCode, 403);
  assert.equal((await save(first, "11", 61000)).statusCode, 400);
  assert.equal((await save(first, "11", 23000)).statusCode, 200);
  await save(first, "11", 32000);
  assert.deepEqual(await list(await login("second")), []);
  await app.close();
  start();
  const device = await login("first");
  assert.deepEqual(await list(device), [
    {
      series: "99",
      drama: true,
      id: "11",
      name: "测试短剧",
      image: null,
      number: 1,
      position: 32000,
      duration: 60000,
    },
  ]);
  await details(device);
  await save(device, "11", 60000, true);
  const [next] = await list(device);
  assert.equal(next.id, "12");
  assert.equal(next.position, 0);
  await save(device, "12", 60000, true);
  assert.deepEqual(await list(device), []);
});

test("concurrent progress writes retain only the latest 24 shows in playback order", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "liauto-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = dramaHistory(root);
  await Promise.all(Array.from({ length: 25 }, (_, series) => store.save("user", series, { series })));
  const list = await store.list("user");
  assert.equal(list.length, 24);
  assert.equal(list[0].series, 24);
  assert.equal(list.at(-1).series, 1);
});
