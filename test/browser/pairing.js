import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { chromium } from "playwright-core";
import { installEmby } from "../../server/emby.js";
import { configureHousehold } from "../../server/household.js";

test("first scan links the library, subsequent scans require only the household password", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "liauto-qr-"));
  const prev = process.env.DRAMA_HISTORY_DIR;
  process.env.DRAMA_HISTORY_DIR = dir;
  const password = "a-fixture-household";
  const app = Fastify(),
    emby = Fastify();
  let browser,
    logins = 0;
  t.after(async () => {
    await browser?.close();
    await app.close();
    await emby.close();
    if (prev === undefined) delete process.env.DRAMA_HISTORY_DIR;
    else process.env.DRAMA_HISTORY_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  });
  await configureHousehold(password);
  const user = { Id: "family", Name: "demo", Policy: { EnableRemoteAccess: true } };
  emby.post("/emby/Users/AuthenticateByName", async (req) => {
    assert.deepEqual(req.body, { Username: "demo", Pw: "fixture-password" });
    logins++;
    return { User: user, AccessToken: "fixture-token" };
  });
  emby.get("/emby/Users/family", async () => user);
  installEmby(app, await emby.listen({ host: "127.0.0.1", port: 0 }));
  await app.register(fastifyStatic, { root: resolve("dist"), wildcard: false });
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const car = await browser.newPage({ viewport: { width: 960, height: 500 } });
  car.setDefaultTimeout(9000);
  for (let first of [true, false]) {
    await car.context().clearCookies();
    const started = car.waitForResponse((r) => r.url().endsWith("/api/pair/start"));
    await car.goto(url);
    const { code, digits } = await (await started).json();
    await car.locator(".pair-qr svg").waitFor();
    assert.equal(await car.evaluate(() => document.body.scrollHeight <= innerHeight), true);
    const phone = await browser.newPage({
      viewport: { width: 390, height: 780 },
      isMobile: true,
      hasTouch: true,
    });
    phone.setDefaultTimeout(9000);
    await phone.goto(url + "/#pair=" + code);
    await phone.getByText(digits, { exact: true }).waitFor();
    assert.equal(await phone.locator("input[type=password]").count(), 1);
    assert.equal(await phone.locator("input[name=username]").count(), 0);
    const home = phone.getByLabel("家庭密码");
    if (first) {
      await home.fill("invalid");
      await phone.getByRole("button", { name: "登录车机" }).click();
      await phone.getByText("家庭密码不正确").waitFor();
    }
    await home.fill(password);
    await phone.getByRole("checkbox").check();
    await phone.getByRole("button", { name: "登录车机" }).click();
    if (first) {
      await phone.getByLabel("Emby 用户名").fill("demo");
      await phone.getByLabel("Emby 密码").fill("fixture-password");
      await phone.getByRole("button", { name: "关联并登录车机" }).click();
    }
    await phone.getByText("验证通过").waitFor();
    await car.getByText("谁在观看？").waitFor();
    assert.equal(logins, 1);
    assert.equal((await phone.context().cookies()).length, 0);
    const [cookie] = await car.context().cookies();
    assert.ok(cookie.httpOnly && cookie.expires > Date.now() / 1000 + 89 * 86400);
    assert.equal(await car.locator("video").count(), 0);
    await phone.close();
  }
});
