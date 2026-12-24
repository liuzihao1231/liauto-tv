import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { chromium } from "playwright-core";
import { installEmby } from "../../server/emby.js";

test("Chrome restores the family picker after browser and server restart without submitting a password", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "liauto-browser-"));
  const old = process.env.DRAMA_HISTORY_DIR;
  process.env.DRAMA_HISTORY_DIR = join(dir, "history");
  const emby = Fastify();
  let app,
    context,
    url,
    port = 0,
    logins = 0;
  t.after(async () => {
    await context?.close();
    await app?.close();
    await emby.close();
    if (old === undefined) delete process.env.DRAMA_HISTORY_DIR;
    else process.env.DRAMA_HISTORY_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const user = { Id: "user", Name: "demo", Policy: { EnableRemoteAccess: true } };
  emby.post("/emby/Users/AuthenticateByName", async () => {
    logins++;
    return { User: user, AccessToken: "fixture" };
  });
  emby.get("/emby/Users/user", async () => user);
  emby.post("/emby/Sessions/Logout", async (_, reply) => reply.code(204).send());
  const upstream = await emby.listen({ host: "127.0.0.1", port: 0 });
  async function open() {
    await context?.close();
    await app?.close();
    app = Fastify();
    installEmby(app, upstream);
    await app.register(fastifyStatic, { root: resolve("dist"), wildcard: false });
    url = await app.listen({ host: "127.0.0.1", port });
    port = app.server.address().port;
    context = await chromium.launchPersistentContext(join(dir, "chrome"), {
      channel: "chrome",
      headless: true,
      viewport: { width: 960, height: 500 },
    });
    const page = context.pages()[0];
    await page.goto(url);
    return page;
  }
  let page = await open();
  await page.getByLabel("用户名").fill("demo");
  await page.getByLabel("密码").fill("test");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "进入片库" }).click();
  await page.getByText("谁在观看？").waitFor();
  assert.equal(await page.evaluate(() => document.cookie), "");
  page = await open();
  await page.getByText("谁在观看？").waitFor();
  assert.equal(logins, 1);
  await page.getByRole("button", { name: "退出账号" }).click();
  await page.getByLabel("用户名").waitFor();
  page = await open();
  await page.getByLabel("用户名").waitFor();
  assert.equal(logins, 1);
});
