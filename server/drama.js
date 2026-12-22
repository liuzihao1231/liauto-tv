import { dramaHistory } from "./dramaHistory.js";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const run = promisify(execFile);
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
function cover(url) {
  return typeof url === "string" &&
    url.length <= 2048 &&
    /^https:\/\/[a-z0-9.-]+\.(fqnovelpic|byteimg|fanqienovel)\.com\//i.test(url)
    ? url
    : null;
}
function number(value) {
  if (typeof value !== "string" || !/^\d{1,24}$/.test(value)) throw fail(400, "剧集编号错误");
  return value;
}

export function installDrama(app, base) {
  if (!base) return;
  const storage = "/tmp/liauto-drama";
  const history = dramaHistory();
  const pending = new Map();
  const source = new URL(base);

  async function call(method, ...args) {
    let result;
    try {
      const res = await fetch(new URL("/api/call", source), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method, args }),
        redirect: "error",
        signal: AbortSignal.timeout(18000),
      });
      result = await res.json();
    } catch {
      throw fail(502, "暂时无法连接短剧猫，请稍后重试");
    }
    if (!result.ok || !result.data) throw fail(502, "短剧猫暂时无法提供此内容，请稍后重试");
    return result.data;
  }

  app.get("/api/drama/items", async (req) => {
    const { parent, search, cursor = "" } = req.query;
    if (parent) {
      const d = await call("SeriesDetail", number(parent));
      const items = d.episodes.map((e, i) => ({
        id: number(e.videoId),
        series: parent,
        drama: true,
        number: e.index ?? i + 1,
        name: d.title + " · 第 " + (e.index ?? i + 1) + " 集",
        locked: !!e.locked,
      }));
      req.viewer.drama ||= new Map();
      const allowed = req.viewer.drama;
      allowed.delete(parent);
      if (allowed.size >= 6) allowed.delete(allowed.keys().next().value);
      allowed.set(parent, { items, name: d.title, image: cover(d.cover) || req.viewer.covers?.get(parent) });
      return { items, total: items.length };
    }
    if (typeof cursor !== "string" || cursor.length > 2048) throw fail(400, "页码无效");
    const page = search
      ? await call("Search", String(search).slice(0, 80), cursor)
      : await call("FindTab", cursor);
    const seen = new Set();
    const items = [];
    for (const d of page.items || []) {
      if (!/^\d{1,24}$/.test(d.id) || seen.has(d.id)) continue;
      seen.add(d.id);
      items.push({
        id: d.id,
        name: d.title,
        folder: true,
        drama: true,
        count: d.episodeCount,
        image: cover(d.cover),
      });
    }
    const covers = (req.viewer.covers ||= new Map());
    for (const item of items) {
      covers.set(item.id, item.image);
      if (covers.size > 200) covers.delete(covers.keys().next().value);
    }
    return { items, total: items.length, cursor: page.hasMore ? page.cursor : "" };
  });

  // The authenticated file endpoint serves only completed episodes. Pending files stay private.
  async function prune() {
    const names = (await fs.readdir(storage)).filter((n) => /^\d+\.mp4$/.test(n));
    const files = await Promise.all(
      names.map(async (name) => {
        const file = join(storage, name);
        return { file, ...(await fs.stat(file).catch(() => ({ size: 0, mtimeMs: 0 }))) };
      }),
    );
    let bytes = 0;
    for (const entry of files.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      bytes += entry.size;
      if (bytes > 1024 ** 3 || Date.now() - entry.mtimeMs > 86400000)
        await fs.rm(entry.file, { force: true });
    }
  }
  async function transcode(series, video, file) {
    const data = await call("PlayInfo", series, video);
    const quality = ["720p", "540p", "480p", "360p", "1080p"]
      .map((name) => data.qualities.find((q) => q.name === name))
      .find(Boolean);
    if (!quality) throw fail(502, "这集暂时没有可播放的清晰度");
    const url = new URL(quality.url, source);
    if (url.origin !== source.origin || url.pathname !== "/media/" + video + "/" + quality.name)
      throw fail(502, "短剧猫返回的媒体地址格式不受支持");
    const temp = file + "." + randomUUID() + ".mp4";
    try {
      await run(
        "ffmpeg",
        [
          "-nostdin",
          "-v",
          "error",
          "-threads",
          "2",
          "-i",
          url.href,
          "-map",
          "0:v:0",
          "-map",
          "0:a:0?",
          "-c:v",
          "libx264",
          "-threads",
          "4",
          "-preset",
          "ultrafast",
          "-crf",
          "24",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-ac",
          "2",
          "-b:a",
          "128k",
          "-movflags",
          "+faststart",
          temp,
        ],
        { timeout: 240000, killSignal: "SIGKILL" },
      );
      await fs.rename(temp, file);
      await prune();
    } catch {
      throw fail(502, "这集转码失败，请稍后重试或换一集");
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  function authorizedEpisode(req) {
    const { series, video } = req.params;
    const show = req.viewer.drama?.get(number(series));
    number(video);
    const index = show?.items.findIndex((item) => item.id === video && !item.locked) ?? -1;
    if (index < 0) throw fail(403, "请先在片库中打开这部短剧");
    return { show, index };
  }
  app.get("/api/drama/resume", async (req) => ({ items: await history.list(req.viewer.uid) }));
  app.post("/api/drama/:series/:video/progress", { bodyLimit: 1024 }, async (req) => {
    const { show, index } = authorizedEpisode(req);
    const { position, duration, ended } = req.body || {};
    if (
      !Number.isSafeInteger(position) ||
      !Number.isSafeInteger(duration) ||
      position < 0 ||
      duration <= 0 ||
      position > duration ||
      typeof ended !== "boolean"
    )
      throw fail(400, "短剧进度无效");
    const episode = show.items[ended ? index + 1 : index];
    const { series } = req.params;
    // Advance on actual playback completion, never on preparation or prefetch.
    const entry =
      episode && !episode.locked
        ? {
            drama: true,
            series,
            id: episode.id,
            number: episode.number,
            name: show.name,
            image: show.image || null,
            position: ended ? 0 : position,
            duration: ended ? 0 : duration,
          }
        : null;
    await history.save(req.viewer.uid, series, entry);
    return { ok: true };
  });
  function target(req) {
    authorizedEpisode(req);
    const { video } = req.params;
    return join(storage, video + ".mp4");
  }
  app.post("/api/drama/:series/:video/prepare", async (req) => {
    const file = target(req);
    await fs.mkdir(storage, { recursive: true, mode: 0o700 });
    const existing = await fs.stat(file).catch(() => null);
    const { series, video } = req.params;
    if (!existing || Date.now() - existing.mtimeMs > 86400000) {
      if (!pending.has(file)) {
        if (pending.size >= 2) throw fail(503, "转码任务已满，请稍后重试");
        pending.set(
          file,
          transcode(series, video, file).finally(() => pending.delete(file)),
        );
      }
      await pending.get(file);
    }
    return { libmediaUrl: "/api/drama/" + series + "/" + video + "/video.mp4", ext: "mp4" };
  });
  app.get("/api/drama/:series/:video/video.mp4", async (req, reply) => {
    const file = target(req);
    const stats = await fs.stat(file).catch(() => null);
    if (!stats) throw fail(404, "缓存已更新，请重新选集");
    const size = stats.size;
    reply.type("video/mp4").header("Accept-Ranges", "bytes");
    const range = req.headers.range;
    let start = 0,
      end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match?.[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      } else if (match?.[2]) start = Math.max(0, size - Number(match[2]));
      else start = size;
      if (start > end)
        return reply
          .code(416)
          .header("Content-Range", "bytes */" + size)
          .send();
      reply.code(206).header("Content-Range", "bytes " + start + "-" + end + "/" + size);
    }
    reply.header("Content-Length", end - start + 1);
    return req.method === "HEAD" ? reply.send() : reply.send(createReadStream(file, { start, end }));
  });
}
