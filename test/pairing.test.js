import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { installEmby } from "../server/emby.js";
import { configureHousehold } from "../server/household.js";
import { installPairing } from "../server/pairing.js";

const passphrase = "a-test-family-pass";
const account = { username: "demo", password: "emby-test-password" };
test("link once, log in after cookie loss, restore trusted car and keep the shared grant on logout", async (t) => {
  const previous = process.env.DRAMA_HISTORY_DIR;
  const dir = await mkdtemp(join(tmpdir(), "qr-"));
  process.env.DRAMA_HISTORY_DIR = dir;
  const emby = Fastify();
  let app,
    logins = 0,
    logouts = 0,
    status = 200;
  const user = { Id: "family", Name: "demo", Policy: { EnableRemoteAccess: true } };
  emby.post("/emby/Users/AuthenticateByName", async (req, reply) => {
    logins++;
    if (req.body.Username !== account.username || req.body.Pw !== account.password)
      return reply.code(401).send();
    return { User: user, AccessToken: "secret-grant" };
  });
  emby.get("/emby/Users/family", async (req, reply) => {
    assert.equal(req.headers["x-emby-token"], "secret-grant");
    return reply.code(status).send(user);
  });
  emby.post("/emby/Sessions/Logout", async (_, reply) => {
    logouts++;
    return reply.code(204).send();
  });
  const origin = await emby.listen({ host: "127.0.0.1", port: 0 });
  async function restart() {
    await app?.close();
    app = Fastify();
    installEmby(app, origin);
  }
  t.after(async () => {
    await app?.close();
    await emby.close();
    if (previous === undefined) delete process.env.DRAMA_HISTORY_DIR;
    else process.env.DRAMA_HISTORY_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const post = (name, payload = {}, headers = {}) =>
    app.inject({ method: "POST", url: "/api/pair/" + name, headers, payload });
  await restart();
  assert.equal((await post("start")).statusCode, 404);
  await configureHousehold(passphrase);
  await restart();
  assert.equal((await post("start", {}, { "sec-fetch-site": "cross-site" })).statusCode, 403);
  async function scan() {
    const car = (await post("start")).json();
    const phone = { code: car.code };
    assert.match(car.digits, /^\d{4}$/);
    assert.notEqual(car.code, car.proof);
    assert.equal((await post("login", { ...phone, passphrase })).statusCode, 410);
    const scanned = await post("scan", phone);
    assert.equal(scanned.json().digits, car.digits);
    assert.ok(!scanned.body.includes(car.proof));
    assert.equal((await post("poll", car)).json().status, "scanned");
    assert.equal((await post("poll", phone)).statusCode, 410);
    return {
      car,
      phone,
      login: (data = {}) => post("login", { ...phone, passphrase, remember: true, ...data }),
    };
  }
  const first = await scan();
  assert.equal((await first.login({ ...account, passphrase: "wrong" })).statusCode, 401);
  assert.equal(logins, 0);
  assert.deepEqual((await first.login()).json(), { setup: true });
  assert.equal((await first.login({ ...account, password: "wrong" })).statusCode, 401);
  const approval = await first.login(account);
  assert.equal(approval.headers["set-cookie"], undefined);
  assert.deepEqual(approval.json(), { ok: true });
  assert.equal((await post("poll", { ...first.phone, proof: "wrong" })).statusCode, 410);
  const polls = await Promise.all(
    [1, 2].map(() => post("poll", first.car, { "x-forwarded-proto": "https" })),
  );
  assert.deepEqual(polls.map((r) => r.statusCode).sort(), [200, 410]);
  const done = polls.find((r) => r.statusCode === 200);
  assert.deepEqual(done.json(), { status: "done" });
  const cookie = done.headers["set-cookie"].split(";")[0];
  assert.match(done.headers["set-cookie"], /HttpOnly.*Max-Age=7776000.*Secure/);
  for (const file of ["household", "devices"]) {
    const stored = await readFile(join(dir, "sessions", file + ".json"), "utf8");
    for (const secret of [passphrase, account.password, "secret-grant", cookie.split("=")[1]])
      assert.ok(!stored.includes(secret));
  }
  await restart();
  assert.equal((await app.inject({ url: "/api/session", headers: { cookie } })).json().user, "demo");
  await app.inject({ method: "POST", url: "/api/logout", headers: { cookie }, payload: {} });
  assert.equal(logouts, 0);
  const next = await scan();
  assert.deepEqual((await next.login()).json(), { ok: true });
  assert.equal(logins, 2);
  assert.equal((await post("poll", next.car)).json().status, "done");
  const denied = await scan();
  user.Policy.IsDisabled = true;
  assert.equal((await denied.login()).statusCode, 403);
  user.Policy.IsDisabled = false;
  status = 503;
  assert.equal((await denied.login()).statusCode, 502);
  status = 401;
  assert.deepEqual((await denied.login()).json(), { setup: true });
  assert.equal(logins, 2);
});
test("cancelled or expired codes cannot finish, even with pending authorization", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  let now = 1,
    release,
    started;
  const wait = new Promise((r) => {
    started = r;
  });
  let discarded = 0;
  installPairing(app, {
    now: () => now,
    authenticate: () =>
      new Promise((r) => {
        release = r;
        started();
      }),
    signIn: () => assert.fail(),
    discard: () => discarded++,
  });
  const post = (name, payload = {}) => app.inject({ method: "POST", url: "/api/pair/" + name, payload });
  const one = (await post("start")).json();
  await post("scan", { code: one.code });
  const login = post("login", { code: one.code }).then((res) => res.statusCode);
  await wait;
  assert.equal((await post("cancel", { code: one.code })).statusCode, 410);
  await post("cancel", one);
  release({ token: "fixture" });
  assert.equal(await login, 410);
  assert.equal(discarded, 1);
  const two = (await post("start")).json();
  now += two.ttl;
  assert.equal((await post("scan", { code: two.code })).statusCode, 410);
  assert.equal((await post("poll", two)).statusCode, 410);
});
