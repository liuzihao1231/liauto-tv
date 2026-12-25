import { management } from "./phones.js";
import { installEmby } from "./emby.js";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = Number(process.env.PORT || 8080);
const VIDEO_ROOT = path.resolve(process.env.VIDEO_ROOT || path.join(process.cwd(), "media"));
const CACHE_ROOT = path.resolve(process.env.CACHE_ROOT || path.join(process.cwd(), "cache"));
const TRANSCODED_ROOT = path.resolve(process.env.TRANSCODED_ROOT || path.join(process.cwd(), "transcoded"));
const ENABLE_ON_DEMAND_TRANSCODE = process.env.ENABLE_ON_DEMAND_TRANSCODE === "true";
const DIST_ROOT = path.resolve(process.cwd(), "dist");

const VIDEO_EXTENSIONS = new Set([
  ".mp4",
  ".mkv",
  ".mov",
  ".m4v",
  ".avi",
  ".wmv",
  ".flv",
  ".webm",
  ".ts",
  ".mts",
  ".m2ts"
]);

const jobs = new Map();

function idFor(relativePath) {
  return crypto.createHash("sha1").update(relativePath).digest("hex").slice(0, 20);
}

function safeResolveVideo(relativePath) {
  const resolved = path.resolve(VIDEO_ROOT, relativePath);
  if (!resolved.startsWith(VIDEO_ROOT + path.sep) && resolved !== VIDEO_ROOT) {
    throw new Error("Invalid video path");
  }
  return resolved;
}

async function walkVideos(dir, base = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walkVideos(fullPath, base));
      continue;
    }
    const ext = path.extname(entry.name).toLowerCase();
    if (!VIDEO_EXTENSIONS.has(ext)) continue;
    const stat = await fs.stat(fullPath);
    const relativePath = path.relative(base, fullPath);
    files.push({
      id: idFor(relativePath),
      name: entry.name,
      path: relativePath,
      size: stat.size,
      updatedAt: stat.mtimeMs
    });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"));
}

async function dirSize(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  let total = 0;
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await dirSize(fullPath);
      continue;
    }
    const stat = await fs.stat(fullPath);
    total += stat.size;
  }
  return total;
}

async function walkHlsLibraries(dir, base = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const libraries = [];
  let playableFile = null;

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      libraries.push(...await walkHlsLibraries(fullPath, base));
      continue;
    }
    if (entry.name === "index.mp4" && !playableFile) playableFile = entry.name;
    if (entry.name === "index.m3u8") playableFile = entry.name;
  }

  if (playableFile) {
    const relativeDir = path.relative(base, dir);
    const stat = await fs.stat(path.join(dir, playableFile));
    const playableUrl = `/hls/${encodeURI(path.join(relativeDir, playableFile)).replaceAll("%2F", "/")}`;
    libraries.push({
      id: idFor(`hls:${relativeDir}`),
      source: "transcoded",
      name: path.basename(dir),
      path: relativeDir || path.basename(dir),
      size: await dirSize(dir),
      updatedAt: stat.mtimeMs,
      status: "ready",
      hlsUrl: playableUrl,
      libmediaUrl: playableUrl,
      ext: path.extname(playableFile).slice(1)
    });
  }

  return libraries.sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"));
}

async function getVideoById(id) {
  if (fsSync.existsSync(TRANSCODED_ROOT)) {
    const libraries = await walkHlsLibraries(TRANSCODED_ROOT);
    const library = libraries.find((video) => video.id === id);
    if (library) return library;
  }
  const videos = await walkVideos(VIDEO_ROOT);
  const video = videos.find((item) => item.id === id);
  return video ? { ...video, source: "raw" } : undefined;
}

function transcodeDir(videoId) {
  return path.join(CACHE_ROOT, videoId);
}

async function playlistState(videoId) {
  const playlist = path.join(transcodeDir(videoId), "index.m3u8");
  if (!fsSync.existsSync(playlist)) return "missing";
  const text = await fs.readFile(playlist, "utf8");
  return text.includes("#EXT-X-ENDLIST") ? "ready" : "transcoding";
}

async function ensureHls(video) {
  const state = await playlistState(video.id);
  if (state === "ready" || state === "transcoding") return state;
  if (jobs.has(video.id)) return "transcoding";

  const source = safeResolveVideo(video.path);
  const outDir = transcodeDir(video.id);
  await fs.mkdir(outDir, { recursive: true });

  const args = [
    "-hide_banner",
    "-y",
    "-i", source,
    "-map", "0:v:0",
    "-map", "0:a:0?",
    "-sn",
    "-c:v", "libx264",
    "-preset", process.env.FFMPEG_PRESET || "veryfast",
    "-crf", process.env.FFMPEG_CRF || "23",
    "-c:a", "aac",
    "-b:a", process.env.AUDIO_BITRATE || "160k",
    "-ac", "2",
    "-f", "hls",
    "-hls_time", process.env.HLS_TIME || "4",
    "-hls_list_size", "0",
    "-hls_playlist_type", "event",
    "-hls_flags", "independent_segments",
    "-hls_segment_filename", path.join(outDir, "seg_%05d.ts"),
    path.join(outDir, "index.m3u8")
  ];

  const child = spawn("ffmpeg", args, {
    stdio: ["ignore", "ignore", "pipe"]
  });
  const logPath = path.join(outDir, "ffmpeg.log");
  const logStream = fsSync.createWriteStream(logPath, { flags: "a" });
  child.stderr.pipe(logStream);
  jobs.set(video.id, { child, startedAt: Date.now() });
  child.once("exit", (code) => {
    logStream.end(`\nffmpeg exited with code ${code}\n`);
    jobs.delete(video.id);
  });
  return "transcoding";
}

await fs.mkdir(CACHE_ROOT, { recursive: true });
await fs.mkdir(TRANSCODED_ROOT, { recursive: true });

const app = Fastify({ logger: true, logController: new Fastify.LogController({ disableRequestLogging: true }) });
const registeredPhones = installEmby(app);
if (registeredPhones && process.env.PHONE_ADMIN_ADDRESS) {
  const admin = await management(registeredPhones, process.env.PHONE_ADMIN_ADDRESS, DIST_ROOT);
  await admin.listen({ host: "0.0.0.0", port: 8081 });
  app.addHook("onClose", async () => admin.close());
}

await app.register(fastifyStatic, {
  root: CACHE_ROOT,
  prefix: "/cache/",
  decorateReply: false
});
await app.register(fastifyStatic, {
  root: TRANSCODED_ROOT,
  prefix: "/hls/",
  decorateReply: false
});

if (fsSync.existsSync(DIST_ROOT)) {
  await app.register(fastifyStatic, {
    root: DIST_ROOT,
    prefix: "/",
    wildcard: false,
    decorateReply: false
  });
}

app.get("/api/health", async () => process.env.EMBY_URL ? { ok: true } : ({
  ok: true,
  videoRoot: VIDEO_ROOT,
  cacheRoot: CACHE_ROOT,
  transcodedRoot: TRANSCODED_ROOT,
  enableOnDemandTranscode: ENABLE_ON_DEMAND_TRANSCODE
}));

app.get("/api/videos", async () => {
  const videos = [];
  if (fsSync.existsSync(TRANSCODED_ROOT)) {
    videos.push(...await walkHlsLibraries(TRANSCODED_ROOT));
  }
  if (ENABLE_ON_DEMAND_TRANSCODE && fsSync.existsSync(VIDEO_ROOT)) {
    const rawVideos = await walkVideos(VIDEO_ROOT);
    videos.push(...rawVideos.map((video) => ({ ...video, source: "raw", status: "raw" })));
  }
  return videos.sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"));
});

app.post("/api/videos/:id/prepare", async (request, reply) => {
  const video = await getVideoById(request.params.id);
  if (!video) return reply.code(404).send({ error: "Video not found" });
  if (video.source === "transcoded") {
    return {
      id: video.id,
      status: "ready",
      hlsUrl: video.hlsUrl,
      libmediaUrl: video.libmediaUrl,
      ext: video.ext
    };
  }
  if (!ENABLE_ON_DEMAND_TRANSCODE) {
    return reply.code(409).send({ error: "On-demand NAS transcoding is disabled" });
  }
  const status = await ensureHls(video);
  return {
    id: video.id,
    status,
    hlsUrl: `/cache/${video.id}/index.m3u8`,
    libmediaUrl: `/cache/${video.id}/index.m3u8`,
    ext: "m3u8"
  };
});

app.get("/api/videos/:id/status", async (request, reply) => {
  const video = await getVideoById(request.params.id);
  if (!video) return reply.code(404).send({ error: "Video not found" });
  if (video.source === "transcoded") {
    return {
      id: video.id,
      status: "ready",
      running: false
    };
  }
  if (!ENABLE_ON_DEMAND_TRANSCODE) {
    return {
      id: video.id,
      status: "disabled",
      running: false
    };
  }
  const state = await playlistState(video.id);
  return {
    id: video.id,
    status: state === "missing" && jobs.has(video.id) ? "transcoding" : state,
    running: jobs.has(video.id)
  };
});

app.get("/*", async (request, reply) => {
  const indexPath = path.join(DIST_ROOT, "index.html");
  if (!fsSync.existsSync(indexPath)) {
    return reply.code(404).send({ error: "Build the frontend first with npm run build" });
  }
  return reply.type("text/html").send(await fs.readFile(indexPath));
});

// An unconfigured local library has no authentication. Keep it on loopback.
const host = process.env.EMBY_URL ? process.env.HOST || "127.0.0.1" : "127.0.0.1";
await app.listen({ port: PORT, host });
