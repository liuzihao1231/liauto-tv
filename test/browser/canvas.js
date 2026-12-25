import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { chromium } from "playwright-core";

// Install before any application script. DOM checks alone miss detached players.
function watchVideoElements() {
  window.videoChecks = { created: 0, inserted: 0 };
  for (const name of ["createElement", "createElementNS"]) {
    const original = Document.prototype[name];
    Document.prototype[name] = function (...args) {
      const element = original.apply(this, args);
      if (element instanceof HTMLVideoElement) window.videoChecks.created++;
      return element;
    };
  }
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof HTMLVideoElement || node.querySelector?.("video")) window.videoChecks.inserted++;
      }
    }
  }).observe(document, { childList: true, subtree: true });
}

async function fixtures(dir) {
  const ffmpeg = (...args) =>
    execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", ...args], { cwd: dir });
  ffmpeg(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=24:duration=6",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=6",
    "-c:v",
    "libx264",
    "-g",
    "24",
    "-c:a",
    "aac",
    "-movflags",
    "+faststart",
    "clip.mp4",
  );
  ffmpeg("-i", "clip.mp4", "-c", "copy", "-hls_time", "2", "-hls_list_size", "0", "clip.m3u8");

  ffmpeg(
    "-i",
    "clip.mp4",
    "-vf",
    "transpose=1",
    "-c:v",
    "libx264",
    "-g",
    "24",
    "-c:a",
    "copy",
    "-movflags",
    "+faststart",
    "portrait.mp4",
  );
  // Separate fMP4 audio and video tracks, local and deterministic.
  ffmpeg(
    "-i",
    "clip.mp4",
    "-map",
    "0:v",
    "-map",
    "0:a",
    "-c",
    "copy",
    "-f",
    "dash",
    "-seg_duration",
    "2",
    "-use_timeline",
    "1",
    "clip.mpd",
  );
  const app = Fastify();
  await app.register(fastifyStatic, { root: resolve("dist"), wildcard: false });
  await app.register(fastifyStatic, { root: dir, prefix: "/fixtures/", decorateReply: false });
  const media = (ext) => ({ ext, libmediaUrl: "/fixtures/clip." + ext });
  app.get("/api/session", () => ({
    enabled: true,
    user: "demo",
    local: true,
    drama: true,
    family: true,
    bili: true,
    tencent: true,
  }));
  app.get("/api/tencent/account", async () => ({ name: null }));
  app.post("/api/tencent/qr", async () => ({ id: "demo", url: "https://example.org/authorize" }));
  app.post("/api/tencent/poll", async () => ({ state: "bound", name: "TX user" }));
  app.get("/api/tencent/items", async () => ({
    items: [{ name: "TX show", id: "tx", vid: "first", tencent: true }],
  }));
  app.post("/api/tencent/prepare", async (req) => ({
    ...media(req.body.vid === "first" ? "m3u8" : "mp4"),
    txId: "tx",
    quality: 720,
    qualities: [{ id: 720, name: "720P" }],
  }));
  app.post("/api/tencent/play/tx/progress", async () => ({ ok: true }));
  let bound = false;
  app.get("/api/bili/account", async () => ({ name: bound ? "Test user" : null }));
  app.post("/api/bili/qr", async () => ({ id: "demo", url: "https://account.bilibili.com/example" }));
  app.post("/api/bili/poll", async () => {
    bound = true;
    return { state: "bound", name: "Test user" };
  });
  app.get("/api/bili/items", async (req) => ({
    items: [
      {
        id: "BV1234567890-1",
        page: 1,
        bvid: "BV1234567890",
        bili: true,
        name: "Bili " + req.query.view,
        author: "Test owner",
        duration: 12000,
      },
    ],
    next: "",
  }));
  app.post("/api/bili/prepare", async (req) => ({
    libmediaUrl:
      req.body.mp4Only || req.body.page === 2
        ? "/fixtures/clip.mp4?p=" + req.body.page
        : "/fixtures/clip.mpd",
    ext: req.body.mp4Only || req.body.page === 2 ? "mp4" : "mpd",
    quality: 64,
    qualities: [{ id: 64, name: "720P" }],
    biliId: "test",
    parts: [
      { page: 1, name: "Part one" },
      { page: 2, name: "Part two" },
    ],
  }));
  app.post("/api/bili/play/test/progress", async () => ({ ok: true }));
  const profiles = [{ id: "main", name: "主档案", avatar: 0 }];
  app.get("/api/profiles", () => ({ items: profiles }));
  app.post("/api/profiles", (req) => {
    const member = { id: "guest", ...req.body };
    profiles.push(member);
    return { items: profiles, member };
  });
  app.get("/api/emby/items", (req) => ({
    items: [{ id: "1", name: req.headers["x-liauto-member"] === "guest" ? "家庭片库" : "HLS" }],
    total: 1,
  }));
  app.post("/api/emby/prepare/1", () => ({ ...media("m3u8"), playId: "demo", mode: "hls" }));
  app.post("/api/emby/play/demo/report", () => ({}));
  app.get("/api/videos", () => [{ id: "2", name: "MP4", path: "clip.mp4" }]);
  app.post("/api/videos/2/prepare", () => media("mp4"));
  app.get("/api/drama/items", (req) => {
    const items = req.query.parent
      ? [1, 2].map((number) => ({
          id: String(number),
          number,
          series: "3",
          drama: true,
          name: "片段" + number,
        }))
      : [{ id: "3", folder: true, drama: true, count: 2, name: "连播测试" }];
    return { items, total: items.length };
  });
  let history = [];
  app.get("/api/drama/resume", () => ({ items: history }));
  app.post("/api/drama/3/:id/progress", (req) => {
    const { ended, position, duration } = req.body;
    const number = Number(req.params.id) + Number(ended);
    history =
      number > 2
        ? []
        : [
            {
              series: "3",
              id: String(number),
              number,
              drama: true,
              name: "连播测试",
              position: ended ? 0 : position,
              duration,
            },
          ];
    return { ok: true };
  });
  app.post("/api/drama/3/:id/prepare", (req) => ({
    ext: "mp4",
    libmediaUrl: "/fixtures/portrait.mp4?episode=" + req.params.id,
  }));
  return app;
}

test("HLS, local MP4, Bilibili, Tencent Video, short drama resume and auto-next render moving Canvas frames without video elements", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "liauto-tv-"));
  const app = await fixtures(dir).catch(async (error) => {
    await rm(dir, { recursive: true, force: true });
    throw error;
  });
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--mute-audio"] });
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.addInitScript(watchVideoElements);
  await page.addInitScript(() => {
    const fullscreen = Element.prototype.requestFullscreen;
    window.fullscreenCalls = [];
    Element.prototype.requestFullscreen = function (options) {
      window.fullscreenCalls.push([this.tagName, options?.navigationUI]);
      return fullscreen.call(this, options);
    };
    const Original = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends Original {
      constructor(ctx, name, options) {
        super(ctx, name, options);
        if (name.includes("buffered-pcm")) window.currentPCM = this;
      }
    };
  });
  await page.goto(url);
  const click = (text) => page.getByRole("button", { name: text, exact: true }).click();
  const panel = page.locator(".libmedia-player");
  async function start() {
    await page.getByText(/已加载/).waitFor();
    await panel.click();
  }
  async function checkFrames() {
    // Verify different non-black frames; an empty Canvas would pass a tag count.
    await page.waitForFunction(
      () => {
        const canvas = document.querySelector(".libmedia-player canvas");
        if (!canvas?.width) return false;
        const sample = document.createElement("canvas");
        sample.width = 16;
        sample.height = 9;
        const ctx = sample.getContext("2d");
        ctx.drawImage(canvas, 0, 0, 16, 9);
        const pixels = ctx.getImageData(0, 0, 16, 9).data;
        if (!pixels.some((value, i) => i % 4 !== 3 && value > 40)) return false;
        const frame = pixels.join(",");
        const changed = canvas.previousFrame && canvas.previousFrame !== frame;
        canvas.previousFrame = frame;
        return changed;
      },
      undefined,
      { polling: 100 },
    );
    assert.deepEqual(await page.evaluate(() => window.videoChecks), { created: 0, inserted: 0 });
  }

  await click("添加成员");
  await page.getByLabel("昵称").fill("小熊");
  await click("白兔");
  await click("创建并进入");
  await click("车机检测");
  await click("测试全屏");
  await page.getByText(/^已进入全屏/).waitFor();
  await click("退出全屏");
  await page.getByText(/^已退出全屏/).waitFor();
  await click("返回片库");
  await page.locator(".poster").filter({ hasText: "家庭片库" }).click();
  const saved = page.waitForRequest(
    (req) =>
      req.url().endsWith("/api/emby/play/demo/report") &&
      req.headers()["x-liauto-member"] === "guest" &&
      req.postDataJSON().position > 0,
  );
  await start();
  await checkFrames();
  await click("全屏");
  await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
  await checkFrames();
  assert.deepEqual(await page.evaluate(() => window.fullscreenCalls), [
    ["HTML", "hide"],
    ["HTML", "hide"],
  ]);
  await page.waitForFunction(() => +document.querySelector("input[type=range]").value >= 1000);
  await click("返回片库");
  await saved;
  await page.waitForFunction(() => !document.fullscreenElement);
  await click("切换成员，当前是小熊");
  await click("主档案");
  await page.locator(".poster").filter({ hasText: "HLS" }).click();
  await start();
  await checkFrames();
  await panel.click();
  await page.getByText(/已暂停/).waitFor();
  await panel.click();
  await page.getByLabel("播放进度").click();
  await checkFrames();
  await click("返回片库");

  await click("B 站");
  await click("绑定 B 站账号");
  await page.getByRole("dialog", { name: "绑定 B 站账号" }).waitFor();
  await page.getByText("Test user", { exact: true }).waitFor();
  await page.locator(".bili .poster").filter({ hasText: "Bili feed" }).waitFor();
  await click("B 站历史");
  await page.locator(".bili .poster").filter({ hasText: "Bili history" }).waitFor();
  await page.getByLabel("搜索 B 站").fill("demo");
  await click("搜索");
  await page.locator(".bili .poster").filter({ hasText: "Bili search" }).click();
  await start();
  await checkFrames();
  await page.getByLabel("B 站倍速").selectOption("1.5");
  const format = page.getByLabel("B 站清晰度").locator("option:checked");
  assert.match(await format.textContent(), /DASH/);
  for (const fallback of [false, true]) {
    const refresh = page.waitForRequest((req) => req.url().endsWith("/api/bili/prepare"));
    await page.evaluate(() => {
      const node = window.currentPCM;
      window.currentPCM = null;
      node.onprocessorerror();
    });
    assert.equal((await refresh).postDataJSON().mp4Only, fallback);
    await page.waitForFunction(() => !!window.currentPCM);
    await checkFrames();
    assert.match(await format.textContent(), fallback ? /MP4/ : /DASH/);
    assert.equal(await page.getByLabel("B 站倍速").inputValue(), "1.5");
  }
  await page.getByLabel("分 P").selectOption("2");
  await start();
  await checkFrames();
  await page.getByLabel("B 站倍速").selectOption("1");
  await click("返回片库");
  await click("腾讯视频");
  await click("绑定腾讯视频账号");
  await page.getByRole("dialog", { name: "绑定腾讯视频账号" }).locator("svg").waitFor();
  assert.equal(await page.locator("iframe,video").count(), 0);
  await page.getByText("TX user · 解绑").waitFor();
  await page.locator(".bili .poster").filter({ hasText: "TX show" }).click();
  await start();
  await checkFrames();
  assert.equal(await page.locator("iframe,video").count(), 0);
  await page.getByLabel("腾讯视频倍速").selectOption("2");
  await checkFrames();
  assert.equal(await page.getByLabel("腾讯视频倍速").inputValue(), "2");
  await page.getByLabel("腾讯视频倍速").selectOption("1");
  await click("返回片库");
  await click("本地视频");
  await page.locator(".poster").filter({ hasText: "MP4" }).click();
  await start();
  await checkFrames();
  await click("返回片库");

  await click("红果短剧");
  await page.locator(".poster").filter({ hasText: "连播测试" }).click();
  await click("第 1 集");
  await start();
  await checkFrames();
  await page.getByText("下一集已缓存").waitFor();
  const canvasX = async () => (await panel.locator("canvas").boundingBox()).x;
  const center = await canvasX();
  await click("画面靠左");
  assert.ok((await canvasX()) < center - 80);
  await click("画面靠右");
  assert.ok((await canvasX()) > center + 80);
  await click("画面居中");
  assert.equal(await canvasX(), center);
  await page.waitForFunction(() => +document.querySelector("input[type=range]").value >= 3000);
  await panel.click();
  await page.getByText(/已暂停/).waitFor();
  await click("返回片库");
  const resumed = page.waitForResponse((r) => r.url().endsWith("/api/drama/resume"));
  await click("继续观看");
  const [checkpoint] = (await (await resumed).json()).items;
  assert.ok(checkpoint.position >= 2000);
  const card = page.locator(".poster").filter({ hasText: "连播测试" });
  await card.getByText(/第 1 集 · 看到 0:0[1-5]/).waitFor();
  await page.locator(".poster").filter({ hasText: "HLS" }).waitFor();
  assert.equal(await card.locator(".progress").count(), 1);
  await card.click();
  await page.getByText("片段1", { exact: true }).waitFor();
  await click("选集");
  const picker = page.getByRole("dialog", { name: "短剧选集" });
  assert.equal(await picker.locator('[aria-current="true"]').innerText(), "第 1 集");
  await picker.getByRole("button", { name: "关闭" }).click();
  await page.getByLabel("短剧倍速").selectOption("2");
  // Verify the restored position directly, even on machines that render the first frames slowly.
  const restarted = page.waitForRequest((r) => r.url().endsWith("/api/drama/3/1/progress"));
  await start();
  assert.equal((await restarted).postDataJSON().position, checkpoint.position);
  await checkFrames();
  await page.getByText("片段2", { exact: true }).waitFor();
  await checkFrames();
  await page.getByText(/播放完毕/).waitFor();
  await click("返回片库");
  await page.getByText("1 项", { exact: true }).waitFor();
  assert.equal(await card.count(), 0);
  await click("红果短剧");
  await page.locator(".poster").filter({ hasText: "连播测试" }).click();
  await click("第 1 集");
  await page.getByText(/已加载/).waitFor();
  await click("画面靠右");
  await click("选集");
  await picker.getByRole("button", { name: "第 2 集" }).click();
  await page.getByText("片段2", { exact: true }).waitFor();
  await checkFrames();
  assert.ok((await canvasX()) > center + 80);
  await click("返回片库");
  assert.deepEqual(await page.evaluate(() => window.videoChecks), { created: 0, inserted: 0 });
  assert.equal(await page.locator("video").count(), 0);
});
