import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { installEmby } from "../server/emby.js";
import { rememberSeconds } from "../server/remember.js";

async function service(t) {
  const dir = await mkdtemp(join(tmpdir(), "remember-"));
  const previous = {
    DRAMA_HISTORY_DIR: process.env.DRAMA_HISTORY_DIR,
    REQUIRE_REMOTE_ACCESS: process.env.REQUIRE_REMOTE_ACCESS,
  };
  process.env.DRAMA_HISTORY_DIR = dir;
  process.env.REQUIRE_REMOTE_ACCESS = "true";
  const emby = Fastify();
  const user = { Id: "home", Name: "demo", Policy: { IsAdministrator: true, EnableRemoteAccess: true } };
  const state = { login: 0, validations: 0, status: 200, user };
  emby.post("/emby/Users/AuthenticateByName", async (req) => {
    state.login++;
    return { User: user, AccessToken: "access-only-" + state.login };
  });
  emby.get("/emby/Users/home", async (req, reply) => {
    assert.match(req.headers["x-emby-token"], /^access-only-/);
    state.validations++;
    if (state.status !== 200) return reply.code(state.status).send();
    return user;
  });
  emby.post("/emby/Sessions/Logout", async (_, reply) => reply.code(204).send());
  const base = await emby.listen({ host: "127.0.0.1", port: 0 });
  let app;
  async function restart() {
    await app?.close();
    app = Fastify();
    installEmby(app, base);
  }
  t.after(async () => {
    await app?.close();
    await emby.close();
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await restart();
  async function login(remember = true) {
    const res = await app.inject({
      method: "POST",
      url: "/api/login",
      headers: { "x-forwarded-proto": "https" },
      payload: { username: "demo", password: "demo-pass", remember },
    });
    assert.equal(res.statusCode, 200);
    const cookie = res.headers["set-cookie"];
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    assert.match(cookie, /; Secure/);
    if (remember) assert.ok(cookie.includes("Max-Age=" + rememberSeconds));
    else assert.doesNotMatch(cookie, /Max-Age|Expires/);
    assert.ok(!res.body.includes("access-only-"));
    return cookie.split(";")[0];
  }
  const session = (cookie) => app.inject({ url: "/api/session", headers: { cookie } });
  const logout = (cookie) =>
    app.inject({ method: "POST", url: "/api/logout", headers: { cookie }, payload: {} });
  const contents = () => readFile(join(dir, "sessions", "devices.json"), "utf8");
  return { state, restart, login, session, logout, contents };
}

test("trusted device survives restarts, restores current permissions, and logs out independently", async (t) => {
  const { state, restart, login, session, logout, contents } = await service(t);
  const car = await login(),
    phone = await login(),
    temporary = await login(false);
  const saved = await contents();
  for (const text of ["demo-pass", "access-only-", car.split("=")[1], phone.split("=")[1]])
    assert.ok(!saved.includes(text));
  assert.equal(JSON.parse(saved).length, 2);
  assert.equal((await session(temporary)).json().user, "demo");
  await restart();
  state.user.Policy.IsAdministrator = false;
  assert.equal((await session(temporary)).json().user, null);
  const responses = await Promise.all([session(car), session(car)]);
  for (const r of responses) {
    assert.equal(r.json().user, "demo");
    assert.equal(r.json().local, false);
  }
  assert.equal(state.validations, 1);
  assert.equal(state.login, 3);
  const signout = await logout(car);
  assert.match(signout.headers["set-cookie"], /Max-Age=0/);
  await restart();
  assert.equal((await session(car)).json().user, null);
  assert.equal((await session(phone)).json().user, "demo");
});
test("transient outage keeps login, revoked grant or remote permission invalidates it", async (t) => {
  const { state, restart, login, session, contents } = await service(t);
  const car = await login();
  await restart();
  state.status = 503;
  assert.equal((await session(car)).statusCode, 502);
  assert.equal(JSON.parse(await contents()).length, 1);
  state.status = 200;
  assert.equal((await session(car)).json().user, "demo");
  await restart();
  state.status = 401;
  assert.equal((await session(car)).json().user, null);
  assert.equal(JSON.parse(await contents()).length, 0);
  state.status = 200;
  const another = await login();
  await restart();
  state.user.Policy.EnableRemoteAccess = false;
  assert.equal((await session(another)).json().user, null);
  assert.equal(JSON.parse(await contents()).length, 0);
});
test("remembered devices expire after ninety days", async (t) => {
  const { login, session, state, restart } = await service(t);
  const cookie = await login();
  await restart();
  const future = Date.now() + rememberSeconds * 1000 + 5000;
  t.mock.method(Date, "now", () => future);
  assert.equal((await session(cookie)).json().user, null);
  assert.equal(state.validations, 0);
});
