import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { installBili } from "../server/bili.js";
import { biliClient } from "../server/biliClient.js";

const bvid = "BV1234567890";
const json = (data, headers) => Response.json({ code: 0, data }, { headers });
function fixture() {
  let login = 0,
    media = 0;
  const client = biliClient(async (url, options) => {
    const u = new URL(url),
      path = u.pathname,
      cookie = options.headers.Cookie || "";
    assert.equal(options.redirect, "error");
    if (u.hostname === "www.bilibili.com")
      return new Response("home", { headers: { "Set-Cookie": "buvid3=visitor; Path=/" } });
    if (path.endsWith("/generate")) {
      const key = String(++login);
      return json({
        qrcode_key: key,
        url: "https://account.bilibili.com/h5/account-h5/auth/scan-web?key=" + key,
      });
    }
    if (path.endsWith("/poll")) {
      const n = u.searchParams.get("qrcode_key");
      const h = new Headers();
      for (const s of ["DedeUserID=" + n, "SESSDATA=private-session-" + n, "unrelated=never-send"])
        h.append("Set-Cookie", s + "; Path=/; Secure; HttpOnly");
      return json({ code: 0, refresh_token: "do-not-export" }, h);
    }
    if (path === "/x/web-interface/nav") {
      assert.ok(!cookie.includes("unrelated"));
      const n = cookie.match(/DedeUserID=(\d+)/)[1];
      return json({ mid: Number(n), uname: "account-" + n, isLogin: true });
    }
    if (path.endsWith("/view"))
      return json({
        bvid,
        title: "Demo",
        owner: { name: "Owner" },
        pages: [{ page: 1, cid: 8, part: "One" }],
      });
    if (path.endsWith("/playurl"))
      return json({
        format: "mp4720",
        timelength: 100000,
        quality: 64,
        accept_quality: [64],
        durl: [
          {
            url: "https://example.org/wrong.mp4",
            backup_url: ["https://cdn.bilivideo.com/demo.mp4?auth=internal"],
          },
        ],
      });
    if (u.hostname === "cdn.bilivideo.com") {
      assert.equal(options.headers.Range, "bytes=0-2");
      assert.equal(cookie, "");
      media++;
      return new Response("abc", {
        status: 206,
        headers: { "Content-Range": "bytes 0-2/8", "Content-Type": "video/mp4" },
      });
    }
    if (path.endsWith("/cursor")) {
      const n = cookie.match(/SESSDATA=private-session-(\d+)/)[1];
      return json({
        list: [{ title: "History " + n, history: { bvid, page: 1 }, duration: 100, progress: 21 }],
      });
    }
    throw Error("unexpected endpoint");
  });
  return { client, read: () => media };
}

test("Bili binds only the requesting member, seals grants and scopes resume, media and unlink", async (t) => {
  const before = process.env.DRAMA_HISTORY_DIR;
  const dir = await mkdtemp(join(tmpdir(), "bili-"));
  process.env.DRAMA_HISTORY_DIR = dir;
  const key = randomBytes(32),
    mock = fixture();
  let app;
  const viewers = {
    alice: { sid: "one", uid: "home", account: { id: "main" } },
    bob: { sid: "two", uid: "home", account: { id: "bob" } },
    other: { sid: "three", uid: "home", account: { id: "main" } },
  };
  async function start() {
    await app?.close();
    app = Fastify();
    app.addHook("onRequest", async (req) => {
      req.viewer = viewers[req.headers.viewer];
      req.member = req.headers.member || req.viewer.account.id;
    });
    installBili(app, { key, origin: "https://example.org", client: mock.client });
  }
  await start();
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    if (before === undefined) delete process.env.DRAMA_HISTORY_DIR;
    else process.env.DRAMA_HISTORY_DIR = before;
  });
  const send = (viewer, path, payload, headers = {}) =>
    app.inject({
      method: payload ? "POST" : "GET",
      url: "/api/bili/" + path,
      headers: { viewer, ...headers },
      payload,
    });
  const { id } = (await send("alice", "qr", {})).json();
  for (const viewer of ["bob", "other"]) assert.equal((await send(viewer, "poll", { id })).statusCode, 410);
  const bound = await send("alice", "poll", { id });
  assert.equal(bound.headers["set-cookie"], undefined);
  assert.deepEqual(bound.json(), { name: "account-1", state: "bound" });
  assert.equal((await send("alice", "poll", { id })).statusCode, 410);
  assert.equal((await send("bob", "account")).json().name, null);
  assert.equal((await send("bob", "account", undefined, { member: "main" })).statusCode, 403);
  const second = (await send("bob", "qr", {})).json();
  assert.equal((await send("bob", "poll", { id: second.id })).json().name, "account-2");
  for (const file of await readdir(join(dir, "bili"))) {
    const s = await readFile(join(dir, "bili", file), "utf8");
    assert.ok(!/private-session|SESSDATA|account-|do-not-export/.test(s));
  }
  await start();
  assert.equal((await send("other", "account")).json().name, "account-1");
  for (const [who, n] of [
    ["alice", 1],
    ["bob", 2],
  ]) {
    const history = (await send(who, "items?view=history")).json().items;
    assert.equal(history[0].name, "History " + n);
    assert.equal(history[0].position, 21000);
  }
  const prep = await send("alice", "prepare", { bvid });
  assert.ok(!prep.body.includes("auth="));
  const { biliId, libmediaUrl } = prep.json();
  const path = libmediaUrl.split("/api/bili/")[1];
  for (const viewer of ["bob", "other"]) assert.equal((await send(viewer, path)).statusCode, 410);
  const res = await send("alice", path, undefined, { range: "bytes=0-2" });
  assert.equal(res.statusCode, 206);
  assert.equal(res.body, "abc");
  assert.equal(mock.read(), 1);
  const progress = "play/" + biliId + "/progress";
  await send("alice", progress, { position: 12500, duration: 100000, ended: false });
  assert.equal((await send("other", "items?view=resume")).json().items[0].position, 12500);
  assert.equal((await send("bob", "items?view=resume")).json().items.length, 0);
  await send("other", "unbind", {});
  assert.equal((await send("alice", path)).statusCode, 410);
  assert.equal((await send("alice", "items?view=resume")).json().items.length, 0);
  assert.equal((await send("bob", "account")).json().name, "account-2");
  const flow = (await send("alice", "qr", {})).json();
  await send("alice", "cancel", { id: flow.id });
  assert.equal((await send("alice", "poll", { id: flow.id })).statusCode, 410);
});
