import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { installEmby } from "../server/emby.js";

test("family members have independent Emby and drama records across tabs, renames and restarts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "family-"));
  const upstream = Fastify();
  const old = { DRAMA_HISTORY_DIR: process.env.DRAMA_HISTORY_DIR, DRAMA_URL: process.env.DRAMA_URL };
  let app;
  t.after(async () => {
    await app?.close();
    await upstream.close();
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const item = {
    Id: "20",
    Name: "春天",
    MediaType: "Video",
    Type: "Movie",
    RunTimeTicks: 900000000,
    UserData: { PlaybackPositionTicks: 140000000, Played: true },
    MediaSources: [{ Id: "m", Container: "mp4", MediaStreams: [{ Type: "Video", Codec: "h264" }] }],
  };
  let sharedReports = 0;
  upstream.post("/emby/Users/AuthenticateByName", async (req) => ({
    User: { Id: req.body.Username, Name: "共享账号" },
    AccessToken: "demo",
  }));
  upstream.get("/emby/Users/home/Items/20", async () => item);
  upstream.get("/emby/Users/home/Items", async (req) => {
    if (req.query.Ids) assert.equal(req.query.Ids, "20");
    return { Items: [item] };
  });
  upstream.get("/emby/Users/home/Items/Resume", async () => ({ Items: [item] }));
  upstream.post("/emby/Sessions/Playing/Progress", async (_, reply) => {
    sharedReports++;
    return reply.code(204).send();
  });
  upstream.post("/api/call", async () => ({
    ok: true,
    data: { title: "星空", episodes: [{ videoId: "30" }, { videoId: "31" }] },
  }));
  const base = await upstream.listen({ host: "127.0.0.1", port: 0 });
  process.env.DRAMA_URL = base;
  process.env.DRAMA_HISTORY_DIR = dir;
  function start() {
    app = Fastify();
    installEmby(app, base);
  }
  start();
  const get = (url, headers) => app.inject({ url, headers });
  const post = (url, headers, payload = {}) => app.inject({ url, method: "POST", headers, payload });
  const login = async (username = "home") => {
    const r = await post("/api/login", {}, { username, password: "demo" });
    assert.equal(r.json().family, true);
    return { cookie: r.headers["set-cookie"].split(";")[0] };
  };
  const profiles = "/api/profiles";
  const main = await login();
  assert.equal((await get(profiles, {})).statusCode, 401);
  assert.equal((await get(profiles, main)).json().items[0].id, "main");
  const add = async (name, avatar) => (await post(profiles, main, { name, avatar })).json().member;
  await mkdir(join(dir, "profiles"), { recursive: true });
  await mkdir(join(dir, "avatars", "home"), { recursive: true });
  await writeFile(
    join(dir, "profiles", "home.json"),
    JSON.stringify([{ id: "main", name: "主档案", avatar: 0, photo: "png" }]),
  );
  await writeFile(join(dir, "avatars", "home", "main.png"), "fixture");
  const portrait = "/api/profiles/main/avatar";
  assert.equal((await get(portrait, {})).statusCode, 401);
  assert.equal((await get(portrait, await login("other"))).statusCode, 404);
  const photo = await get(portrait, main);
  assert.equal(photo.body, "fixture");
  assert.equal(photo.headers["cache-control"], "private, no-store");
  assert.equal(
    (await post(profiles, main, { id: "main", name: "主成员", avatar: 1, photo: "jpg" })).json().member.photo,
    "png",
  );
  const [a, b] = await Promise.all([add("小青", 1), add("小黄", 2)]);
  assert.notEqual(a.id, b.id);
  assert.equal((await get(profiles, main)).json().items.length, 3);
  assert.equal((await post(profiles, main, { name: "小青", avatar: 0 })).statusCode, 400);
  assert.equal((await post(profiles, main, { id: "../bad", name: "甲", avatar: 0 })).statusCode, 400);
  const as = (person, headers = main) => ({ ...headers, "x-liauto-member": person.id });
  const first = as(a),
    second = as(b);
  const resume = "/api/emby/items?view=resume";
  const list = async (headers, url = resume) => (await get(url, headers)).json().items;
  const prepare = async (headers) => (await post("/api/emby/prepare/20", headers)).json();
  const report = (headers, play, position, ended = false) =>
    post("/api/emby/play/" + play.playId + "/report", headers, {
      event: ended ? "stop" : "progress",
      position,
      ended,
    });
  assert.equal((await get(resume, as(a, await login("other")))).statusCode, 403);
  assert.equal((await list(main))[0].position, 14000);
  assert.deepEqual(await list(first), []);
  const fresh = (await list(first, "/api/emby/items?view=latest"))[0];
  assert.equal(fresh.played, false);
  assert.equal(fresh.position, 0);
  const play = await prepare(first);
  assert.equal(play.position, 0);
  assert.equal((await report(second, play, 9000)).statusCode, 403);
  assert.equal((await report(first, play, 23500)).statusCode, 200);
  await report(second, await prepare(second), 48000);
  assert.equal(sharedReports, 0);
  await report(main, await prepare(main), 14000);
  assert.equal(sharedReports, 1);
  assert.equal((await list(first))[0].position, 23500);
  assert.equal((await list(second))[0].position, 48000);
  const drama = "/api/drama/resume";
  await get("/api/drama/items?parent=3", main);
  for (const [who, position] of [
    [main, 4000],
    [first, 7000],
    [second, 32000],
  ]) {
    const result = await post("/api/drama/3/30/progress", who, { position, duration: 60000, ended: false });
    assert.equal(result.statusCode, 200);
  }
  await post(profiles, main, { id: a.id, name: "新昵称", avatar: 5 });
  await app.close();
  start();
  const device = await login();
  const updated = as(a, device);
  assert.equal((await list(device, profiles)).find((x) => x.id === a.id).name, "新昵称");
  assert.equal((await prepare(updated)).position, 23500);
  assert.equal((await list(device, drama))[0].position, 4000);
  assert.equal((await list(updated, drama))[0].position, 7000);
  assert.equal((await list(as(b, device), drama))[0].position, 32000);
  await report(updated, await prepare(updated), 90000, true);
  assert.deepEqual(await list(updated), []);
  assert.equal((await list(updated, "/api/emby/items"))[0].played, true);
  assert.equal((await list(as(b, device)))[0].position, 48000);
  assert.equal(sharedReports, 1);
});
