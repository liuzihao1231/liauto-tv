import { manifest } from "./dash.js";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { join } from "node:path";
import { historyRoot, listStore } from "./dramaHistory.js";
import { biliClient, bv, fail } from "./biliClient.js";

const ticket = () => randomBytes(24).toString("base64url");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const expired = () => fail(410, "绑定码已过期，请重新获取");
const number = (value, max = 10000) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw fail(400, "参数有误");
  return n;
};

export function installBili(app, { key, origin, client = biliClient() }) {
  const store = listStore(join(historyRoot(), "bili"));
  const keyBytes = hkdfSync("sha256", key, Buffer.from(origin), "liauto-tv/bili/v1", 32);
  const pending = new Map(),
    players = new WeakMap();
  const member = (req) => {
    if (!req.viewer?.account || req.viewer.account.id !== req.member) throw fail(403, "请先登录家庭账户");
    return hash(JSON.stringify([origin, req.viewer.uid, req.member]));
  };
  function seal(owner, grant) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", keyBytes, iv);
    cipher.setAAD(Buffer.from(owner));
    return Buffer.concat([
      iv,
      cipher.update(JSON.stringify(grant)),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64");
  }
  async function load(owner) {
    const [entry] = await store.list(owner);
    if (!entry) return null;
    try {
      const raw = Buffer.from(entry, "base64");
      const decipher = createDecipheriv("aes-256-gcm", keyBytes, raw.subarray(0, 12));
      decipher.setAAD(Buffer.from(owner));
      decipher.setAuthTag(raw.subarray(-16));
      return JSON.parse(Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]));
    } catch {
      throw fail(409, "无法恢复 B 站登录，请解绑后重新授权");
    }
  }
  const progressKey = (owner, grant) => "resume-" + hash(owner + "/" + (grant?.mid || "visitor"));
  function state(req) {
    if (!players.has(req.viewer)) players.set(req.viewer, { plays: new Map() });
    return players.get(req.viewer);
  }
  async function cookies(req, grant) {
    if (grant) return grant.jar;
    const local = state(req);
    if (!local.guest) local.guest = await client.visit();
    return local.guest;
  }
  const post = (path, handler) => app.post("/api/bili/" + path, { bodyLimit: 2048 }, handler);
  app.get("/api/bili/account", async (req) => {
    const grant = await load(member(req));
    return { name: grant?.name || null };
  });
  post("unbind", async (req) => {
    const owner = member(req);
    pending.delete(owner);
    await store.change(owner, () => []);
    return { ok: true };
  });
  const timer = setInterval(() => {
    for (const [k, v] of pending) if (v.end <= Date.now()) pending.delete(k);
  }, 30000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
  post("qr", async (req) => {
    const owner = member(req);
    if (await load(owner)) throw fail(409, "请先解绑原来的 B 站账号");
    const entry = { sid: req.viewer.sid, id: ticket(), end: Date.now() + 170000 };
    pending.set(owner, entry);
    const qr = await client.qr();
    if (pending.get(owner) !== entry) throw expired();
    entry.flow = qr;
    return { id: entry.id, url: qr.url };
  });
  post("poll", async (req) => {
    const owner = member(req),
      entry = pending.get(owner);
    const valid = () =>
      entry?.flow &&
      entry.sid === req.viewer.sid &&
      entry.id === req.body?.id &&
      pending.get(owner) === entry &&
      entry.end > Date.now();
    if (!valid()) throw expired();
    if (entry.busy) return { state: "waiting" };
    entry.busy = true;
    try {
      const result = await client.poll(entry.flow);
      if (!valid()) throw expired();
      if (result.state !== "bound") return { state: result.state };
      const { mid, name, jar } = result;
      await store.change(owner, (old) => {
        if (old.length || !valid()) throw expired();
        return [seal(owner, { mid, name, jar, version: ticket() })];
      });
      if (pending.get(owner) === entry) pending.delete(owner);
      return { state: "bound", name };
    } finally {
      entry.busy = false;
    }
  });
  post("cancel", async (req) => {
    const owner = member(req),
      entry = pending.get(owner);
    if (entry?.sid === req.viewer.sid && entry.id === req.body?.id) pending.delete(owner);
    return { ok: true };
  });
  app.get("/api/bili/items", async (req) => {
    const owner = member(req),
      grant = await load(owner);
    const { view = "popular", search = "", cursor = "" } = req.query;
    if (
      !["feed", "popular", "history", "search", "resume"].includes(view) ||
      typeof search !== "string" ||
      search.length > 100 ||
      typeof cursor !== "string" ||
      (cursor && !/^\d{1,20}(:\d{1,12})?$/.test(cursor))
    )
      throw fail(400, "请求参数无效");
    const saved = await store.list(progressKey(owner, grant));
    if (view === "resume") return { items: saved.filter((i) => !i.played), next: "" };
    if (!grant && ["history", "feed"].includes(view)) throw fail(409, "请先绑定 B 站账号");
    const result = await client.list(
      view,
      search.trim(),
      view === "history" ? 1 : number(cursor || 1),
      cursor,
      await cookies(req, grant),
    );
    const positions = new Map(saved.map((i) => [i.bvid, i]));
    return {
      ...result,
      items: result.items.map((item) => {
        const local = positions.get(item.bvid);
        if (!local || (view === "history" && item.page !== local.page)) return item;
        return {
          ...item,
          id: local.id,
          position: local.position,
          page: local.page,
          duration: local.duration,
          played: local.played,
        };
      }),
    };
  });
  post("prepare", async (req) => {
    const { bvid, page = 1, quality = 80 } = req.body || {};
    if (!bv(bvid)) throw fail(400, "请输入正确的 BV 号");
    const owner = member(req),
      grant = await load(owner);
    const { urls, dash, item, ...options } = await client.prepare(
      bvid,
      number(page),
      number(quality, 127),
      await cookies(req, grant),
      req.body.mp4Only === true,
    );
    const progress = progressKey(owner, grant);
    const previous = (await store.list(progress)).find((i) => i.id === item.id);
    const now = Date.now(),
      plays = state(req).plays;
    for (const [key, p] of plays) if (p.end <= now) plays.delete(key);
    while (plays.size >= 6) plays.delete(plays.keys().next().value);
    const id = ticket();
    plays.set(id, {
      owner,
      version: grant?.version,
      progress,
      urls,
      dash,
      item,
      quality: options.quality,
      end: now + 4 * 3600000,
    });
    return {
      ...options,
      biliId: id,
      position: previous?.position || 0,
      ext: dash ? "mpd" : "mp4",
      libmediaUrl: "/api/bili/play/" + id + (dash ? "/stream.mpd" : "/media.mp4"),
    };
  });
  async function active(req) {
    const owner = member(req),
      play = state(req).plays.get(req.params.id);
    if (
      !play ||
      play.owner !== owner ||
      play.end <= Date.now() ||
      play.version !== (await load(owner))?.version
    )
      throw fail(410, "播放已过期，请重新打开");
    return play;
  }
  // A paused tab may outlive its CDN links. Refresh once for both tracks.
  // A different representation needs a new decoder, never splice it in here.
  async function withRenewal(req, play, send) {
    const previous = play.urls || play.dash;
    try {
      return await send();
    } catch (error) {
      if (error.statusCode !== 502 || req.raw.aborted) throw error;
      if (!play.refresh && previous === (play.urls || play.dash)) {
        if (Date.now() - play.lastRenewal < 30000) throw error;
        play.lastRenewal = Date.now();
        play.refresh = (async () => {
          const grant = await load(play.owner);
          if (grant?.version !== play.version) throw expired();
          const next = await client.prepare(
            play.item.bvid,
            play.item.page,
            play.quality,
            await cookies(req, grant),
            !!play.urls,
          );
          if (
            next.quality !== play.quality ||
            next.item.duration !== play.item.duration ||
            !!next.dash !== !!play.dash
          )
            throw error;
          if (play.dash) {
            for (const type of ["audio", "video"]) {
              const old = play.dash[type],
                fresh = next.dash[type];
              if (
                old.codecs !== fresh.codecs ||
                old.timescale !== fresh.timescale ||
                JSON.stringify(old.segments) !== JSON.stringify(fresh.segments)
              )
                throw error;
            }
          }
          play.dash = next.dash;
          play.urls = next.urls;
        })().finally(() => {
          play.refresh = null;
        });
      }
      await play.refresh;
      await active(req);
      return send();
    }
  }
  app.get("/api/bili/play/:id/media.mp4", async (req, reply) => {
    const play = await active(req);
    if (!play.urls) throw fail(404, "无此片源");
    return withRenewal(req, play, () => client.stream(play.urls, req, reply));
  });
  app.get("/api/bili/play/:id/stream.mpd", async (req, reply) => {
    const play = await active(req);
    if (!play.dash) throw fail(404, "无此片源");
    return reply.type("application/dash+xml").send(manifest(play.dash));
  });
  app.get("/api/bili/play/:id/:type/:part", async (req, reply) => {
    const play = await active(req);
    const { type, part } = req.params;
    if (!play.dash || !["audio", "video"].includes(type) || !/^\d{1,5}\.m4s$/.test(part))
      throw fail(404, "没有此分段");
    return withRenewal(req, play, () => client.segment(play.dash[type], Number.parseInt(part, 10), reply));
  });
  post("play/:id/progress", async (req) => {
    const { item, progress } = await active(req);
    const { position, duration, ended } = req.body || {};
    if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0 || position < 0)
      throw fail(400, "无效进度");
    const record = {
      ...item,
      duration: Math.round(duration),
      position: ended ? 0 : Math.min(Math.round(position), duration),
      played: !!ended,
    };
    await store.change(progress, (saved) =>
      [record, ...saved.filter((i) => i.bvid !== item.bvid)].slice(0, 100),
    );
    return { ok: true };
  });
}
