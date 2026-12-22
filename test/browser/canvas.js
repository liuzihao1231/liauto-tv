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

  const app = Fastify();
  await app.register(fastifyStatic, { root: resolve("dist"), wildcard: false });
  await app.register(fastifyStatic, { root: dir, prefix: "/fixtures/", decorateReply: false });
  const media = (ext) => ({ ext, libmediaUrl: "/fixtures/clip." + ext });
  app.get("/api/session", () => ({ enabled: true, user: "demo", local: true, drama: true }));
  app.get("/api/emby/items", () => ({ items: [{ id: "1", name: "HLS" }], total: 1 }));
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
    libmediaUrl: "/fixtures/clip.mp4?episode=" + req.params.id,
  }));
  return app;
}

test("HLS, local MP4, short drama resume and auto-next render moving Canvas frames without video elements", async (t) => {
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

  await page.locator(".poster").filter({ hasText: "HLS" }).click();
  await start();
  await checkFrames();
  await panel.click();
  await page.getByText(/已暂停/).waitFor();
  await panel.click();
  await page.getByLabel("播放进度").click();
  await checkFrames();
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
  await page.waitForFunction(() => +document.querySelector("input[type=range]").value >= 3000);
  await panel.click();
  await page.getByText(/已暂停/).waitFor();
  await click("返回片库");
  await click("继续观看");
  const card = page.locator(".poster").filter({ hasText: "连播测试" });
  await card.getByText(/第 1 集 · 看到 0:0[1-5]/).waitFor();
  await page.locator(".poster").filter({ hasText: "HLS" }).waitFor();
  assert.equal(await card.locator(".progress").count(), 1);
  await card.click();
  await page.getByText("片段1", { exact: true }).waitFor();
  await page.getByLabel("短剧倍速").selectOption("2");
  await start();
  await checkFrames();
  await page.waitForFunction(() => +document.querySelector("input[type=range]").value >= 3000, null, {
    timeout: 1000,
  });
  await page.getByText("片段2", { exact: true }).waitFor();
  await checkFrames();
  await page.getByText(/播放完毕/).waitFor();
  await click("返回片库");
  await page.getByText("1 项", { exact: true }).waitFor();
  assert.equal(await card.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.videoChecks), { created: 0, inserted: 0 });
  assert.equal(await page.locator("video").count(), 0);
});
