import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { chromium } from "playwright-core";
import { installEmby } from "../../server/emby.js";
import { configureHousehold, household } from "../../server/household.js";
import { management, provision } from "../../server/phones.js";

test("LAN invite, persistent device signing, authorization, delegation and revocation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "phone-"));
  const old = { ...process.env };
  const app = Fastify(),
    emby = Fastify();
  let mgr, browser;
  t.after(async () => {
    await browser?.close();
    await mgr?.close();
    await app.close();
    await emby.close();
    for (const k of ["DRAMA_HISTORY_DIR", "PHONE_ONLY", "PLAYER_PUBLIC_URL", "PHONE_SECRET_FILE"]) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
    await rm(dir, { recursive: true, force: true });
  });
  process.env.DRAMA_HISTORY_DIR = dir;
  const secret = join(dir, "admin-secret");
  const pass = "fixture-only-password";
  const user = { Id: "home", Name: "demo", Policy: { EnableRemoteAccess: true } };
  emby.get("/emby/Users/home", async (req) => {
    assert.equal(req.headers["x-emby-token"], "library-grant");
    return user;
  });
  const base = await emby.listen({ host: "127.0.0.1", port: 0 });
  await configureHousehold(pass);
  await (
    await household(base + "/emby")(pass)
  ).bind({ uid: "home", device: "shared", token: "library-grant" });
  await provision(base + "/emby", pass, secret);
  const { admin } = JSON.parse(await readFile(secret));
  Object.assign(process.env, {
    PHONE_ONLY: "true",
    PHONE_SECRET_FILE: secret,
    PLAYER_PUBLIC_URL: "http://127.0.0.1:8080",
  });
  const registry = installEmby(app, base);
  await app.register(fastifyStatic, { root: resolve("dist"), wildcard: false });
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/login", payload: { username: "x", password: "y" } }))
      .statusCode,
    403,
  );
  assert.notEqual((await app.inject({ method: "POST", url: "/manage/list", payload: {} })).statusCode, 200);
  const probe = Fastify();
  const temp = await probe.listen({ host: "127.0.0.1", port: 0 });
  const port = probe.server.address().port;
  await probe.close();
  mgr = await management(registry, new URL(temp).host, resolve("dist"));
  const lan = await mgr.listen({ host: "127.0.0.1", port });
  const adminCall = (headers = {}) =>
    mgr.inject({
      method: "POST",
      url: "/manage/list",
      headers: { host: new URL(lan).host, origin: lan, ...headers },
      payload: {},
    });
  assert.equal((await adminCall()).statusCode, 403);
  assert.equal((await adminCall({ "x-admin-key": admin, "x-forwarded-for": "127.0.0.1" })).statusCode, 403);
  assert.equal((await adminCall({ "x-admin-key": admin, origin: "http://localhost:8081" })).statusCode, 403);
  assert.equal((await adminCall({ "x-admin-key": admin })).statusCode, 200);
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const computer = await browser.newPage();
  computer.setDefaultTimeout(7000);
  await computer.goto(lan);
  await computer.getByRole("alert").waitFor();
  assert.equal(await computer.locator("input").count(), 0);
  await computer.goto("about:blank");
  await computer.goto(lan + "/#admin=" + admin);
  await computer.getByLabel("账户名称").fill("Home");
  const requested = computer.waitForResponse((r) => r.url().endsWith("/manage/invite"));
  await computer.getByRole("button", { name: "创建并生成绑定码" }).click();
  const invite = await (await requested).json();
  await computer.locator(".binding-qr svg").waitFor();
  const car = await browser.newPage({ viewport: { width: 960, height: 500 } });
  const mobile = await browser.newContext({ viewport: { width: 390, height: 770 }, isMobile: true });
  let phone = await mobile.newPage();
  car.setDefaultTimeout(8500);
  mobile.setDefaultTimeout(8500);
  const carRequest = car.waitForResponse((r) => r.url().endsWith("/api/pair/start"));
  await car.goto(url);
  const { code, digits } = await (await carRequest).json();
  await car.locator(".pair-qr svg").waitFor();
  assert.equal(await car.locator("input,button").count(), 0);
  await phone.goto(url + "/#pair=" + code);
  await phone.getByText("这台手机还未绑定").waitFor();
  const bad = await app.inject({
    method: "POST",
    url: "/api/pair/login",
    payload: { code, passphrase: pass },
  });
  assert.equal(bad.statusCode, 403);

  const bind = url + new URL(invite.url).hash;
  await phone.goto("about:blank");
  await phone.goto(bind);
  await phone.getByRole("button", { name: "确认绑定" }).click();
  await phone.getByText("绑定成功").waitFor();
  const [bound] = (await registry.list()).phones;
  const token = invite.url.split("=")[1];
  const replay = await app.inject({ method: "POST", url: "/api/pair/invitation", payload: { token } });
  assert.equal(replay.statusCode, 410);
  await phone.close();
  phone = await mobile.newPage();
  const captured = phone.waitForRequest((r) => r.url().endsWith("/api/pair/login"));
  await phone.goto(url + "/#pair=" + code);
  await phone.getByText("已登录 · Home").waitFor();
  await phone.getByText(digits).waitFor();
  assert.equal(await phone.locator("input[type=password]").count(), 0);
  assert.equal(await phone.getByRole("button", { name: "登录车机" }).count(), 0);
  await car.getByRole("button", { name: "换人扫码，当前是Home" }).waitFor();
  assert.equal(await car.getByText("谁在观看？").count(), 0);
  const current = await car.request.get(url + "/api/session");
  assert.equal((await current.json()).account.id, bound.member);
  const bili = await car.request.get(url + "/api/bili/account");
  assert.equal(bili.status(), 200);
  assert.deepEqual(await bili.json(), { name: null });
  const wrongAccount = await car.request.get(url + "/api/bili/account", {
    headers: { "X-Liauto-Member": "main" },
  });
  assert.equal(wrongAccount.status(), 403);
  const mine = await car.request.get(url + "/api/profiles");
  assert.deepEqual(
    (await mine.json()).items.map((p) => p.name),
    ["Home"],
  );
  const other = await car.request.get(url + "/api/emby/items", { headers: { "X-Liauto-Member": "main" } });
  assert.equal(other.status(), 403);
  assert.equal(
    (await car.request.post(url + "/api/profiles", { data: { name: "Admin", avatar: 0 } })).status(),
    403,
  );
  await car.reload();
  await car.getByRole("button", { name: "换人扫码，当前是Home" }).waitFor();
  const login = (await captured).postDataJSON();
  assert.ok(!login.password && !login.passphrase);
  const second = await app.inject({ method: "POST", url: "/api/pair/start", payload: {} });
  const code2 = second.json().code;
  await app.inject({ method: "POST", url: "/api/pair/scan", payload: { code: code2 } });
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/pair/login", payload: { ...login, code: code2 } }))
      .statusCode,
    403,
  );
  assert.equal((await car.context().cookies())[0].expires, -1);
  // The same phone can authorize another browser immediately. Revocation is per scan.
  const another = await browser.newPage();
  another.setDefaultTimeout(10000);
  const started = another.waitForResponse((r) => r.url().endsWith("/api/pair/start"));
  await another.goto(url);
  const { code: newCode, digits: newDigits } = await (await started).json();
  const otherTab = await mobile.newPage();
  let submitted = false;
  otherTab.on("request", (r) => {
    if (r.url().endsWith("/api/pair/login")) submitted = true;
  });
  await otherTab.goto(url + "/#pair=" + newCode, { referer: "https://scanner.example/" });
  await otherTab.getByText(newDigits).waitFor();
  assert.equal(submitted, false);
  await otherTab.getByRole("button", { name: "数字一致，确认登录" }).click();
  await otherTab.getByText("已登录 · Home").waitFor();
  await another.getByRole("button", { name: "换人扫码，当前是Home" }).waitFor();
  await otherTab.getByRole("button", { name: "退出这次登录" }).click();
  await otherTab.getByText("已退出这次登录").waitFor();
  await another.locator(".pair-qr svg").waitFor();
  assert.equal((await (await car.request.get(url + "/api/session")).json()).account.id, bound.member);
  // A different user's key must select a different account on the same screen.
  const guest = await browser.newPage();
  guest.setDefaultTimeout(9000);
  const guestInvite = await registry.invite(null, "main");
  await guest.goto(url + new URL(guestInvite.url).hash);
  await guest.getByRole("button", { name: "确认绑定" }).click();
  await guest.getByText("绑定成功").waitFor();
  const fresh = another.waitForResponse((r) => r.url().endsWith("/api/pair/start"));
  await another.reload();
  await guest.goto("about:blank");
  await guest.goto(url + "/#pair=" + (await (await fresh).json()).code);
  await another.getByRole("button", { name: "换人扫码，当前是主档案" }).waitFor();
  assert.equal((await (await another.request.get(url + "/api/session")).json()).account.id, "main");
  await phone.getByText("授权另一台手机").click();
  await phone.getByLabel("新账户名称").fill("Guest");
  await phone.getByRole("button", { name: "生成一次性绑定码" }).click();
  await phone.locator(".binding-qr svg").waitFor();
  assert.equal((await registry.list()).pending.length, 1);
  await computer.reload();
  computer.on("dialog", (dialog) => dialog.accept());
  await computer
    .locator(".mgr-record")
    .filter({ hasText: "Home" })
    .getByRole("button", { name: "撤销" })
    .click();
  await computer.getByText(/已撤销绑定/).waitFor();
  assert.equal(await registry.has(bound.id), false);
  assert.equal((await registry.list()).pending.length, 0);
  await car.reload();
  await car.locator(".pair-qr svg").waitFor();
  assert.equal((await car.context().cookies()).length, 0);
});
