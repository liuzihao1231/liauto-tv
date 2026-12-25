import { randomBytes } from "node:crypto";
import { installMemberBinding, memberKey } from "./memberBinding.js";
import { join } from "node:path";
import { historyRoot, listStore } from "./dramaHistory.js";
import { fail, parseLink, validVid, tencentSource } from "./tencentSource.js";

export function installTencent(app, { origin, createSource = tencentSource, authorization }) {
  const store = listStore(join(historyRoot(), "tencent"));
  const sessions = new WeakMap();
  // Public clips are anonymous. An authorized integration must supply both
  // its own QR provider and a scoped client. Never pass a jar to the CDN.
  const binding =
    authorization &&
    installMemberBinding(app, {
      service: "tencent",
      directory: "tencent-accounts",
      label: "腾讯视频",
      origin,
      key: authorization.key,
      client: authorization.provider,
    });
  if (!binding)
    app.get("/api/tencent/account", async (req) => {
      memberKey(req, origin);
      return { enabled: false };
    });
  async function account(req) {
    const owner = memberKey(req, origin);
    const grant = binding && (await binding.load(owner));
    // Keep channel results, in-flight probes and signed media URLs inside
    // the authenticated viewer. Reset everything on account changes, including unbind.
    let state = sessions.get(req.viewer);
    if (state?.owner !== owner || state.version !== grant?.version) {
      const source = grant ? authorization.createSource(grant.jar) : createSource();
      state = { owner, version: grant?.version, source, plays: new Map(), checks: new Map() };
      sessions.set(req.viewer, state);
    }
    return state;
  }
  const allowed = (handler) => async (req, reply) => {
    try {
      return await handler(req, reply, await account(req));
    } catch (err) {
      if (err.statusCode) throw err;
      throw fail(502, "暂时无法连接腾讯视频，请稍后重试");
    }
  };
  async function playable({ source, checks }, vid, quality = 0) {
    if (!validVid(vid)) throw fail(400, "请输入腾讯视频的单集或片段链接");
    const cached = checks.get(vid);
    if (!quality && cached && cached.until > Date.now()) return cached.result;
    const result = (async () => {
      const detail = await source.details({ vid });
      if (!detail.publicClip) throw fail(422, "这里只能播放腾讯公开视频，请换一个链接。");
      const media = await source.prepare({ vid }, quality);
      return { detail, media };
    })();
    if (!quality) {
      if (checks.size >= 64) checks.delete(checks.keys().next().value);
      checks.set(vid, { until: Date.now() + 120000, result });
      result.catch(() => {
        if (checks.get(vid)?.result === result) checks.delete(vid);
      });
    }
    return result;
  }

  app.get(
    "/api/tencent/items",
    allowed(async (req, reply, user) => {
      const { owner, source } = user;
      const { view = "clips", query = "", offset = "0" } = req.query;
      if (typeof query !== "string" || query.length > 600 || !/^\d{1,4}$/.test(offset))
        throw fail(400, "无效的查询");
      const saved = await store.list(owner);
      const start = Number(offset);
      let ids;
      if (view === "search") {
        const link = parseLink(query);
        if (!link?.vid) throw fail(400, "请粘贴腾讯视频的免费单集或片段链接");
        ids = [link.vid];
      } else if (view === "resume") {
        ids = saved.filter((item) => !item.played).map((item) => item.vid);
      } else if (view === "clips" || view === "home") {
        ids = [...new Set((await source.channel("home")).map((item) => item.clip).filter(validVid))];
      } else throw fail(400, "未知频道");
      const batch = ids.slice(start, start + 3);
      const results = await Promise.allSettled(
        batch.map(async (vid) => {
          const { detail, media } = await playable(user, vid);
          const last = saved.find((item) => item.vid === vid);
          return {
            id: "tx-" + vid,
            tencent: true,
            vid,
            name: detail.name,
            image: detail.image,
            author: media.quality ? media.quality + "P" : "公开片段",
            position: last?.position || 0,
            duration: last?.duration || 0,
          };
        }),
      );
      if (view === "search" && results[0]?.status === "rejected") throw results[0].reason;
      if (results.length && results.every((x) => x.status === "rejected" && x.reason?.statusCode === 429))
        throw results[0].reason;
      return {
        items: results.filter((x) => x.status === "fulfilled").map((x) => x.value),
        more: start + 3 < ids.length,
      };
    }),
  );
  app.post(
    "/api/tencent/prepare",
    { bodyLimit: 1024 },
    allowed(async (req, reply, user) => {
      const { owner, plays } = user;
      const { vid, quality = 0, line = "direct" } = req.body || {};
      if (!validVid(vid) || !Number.isInteger(quality) || line !== "direct")
        throw fail(400, "无效的播放请求");
      const { detail, media } = await playable(user, vid, quality);
      const item = { id: "tx-" + vid, vid, tencent: true, name: detail.name, image: detail.image };
      const now = Date.now();
      for (const [k, v] of plays) if (v.end <= now) plays.delete(k);
      while (plays.size >= 4) plays.delete(plays.keys().next().value);
      const id = randomBytes(24).toString("base64url");
      plays.set(id, { owner, item, media, end: now + 4 * 3600000 });
      const last = (await store.list(owner)).find((i) => i.vid === vid);
      return {
        txId: id,
        ext: media.ext,
        qualities: media.qualities,
        quality: media.quality,
        position: last?.position || 0,
        libmediaUrl: "/api/tencent/play/" + id + "/media." + media.ext,
      };
    }),
  );
  function active(req, { plays, owner }) {
    const play = plays.get(req.params.id);
    if (!play || play.owner !== owner || play.end <= Date.now())
      throw fail(410, "会话已过期，请重新打开影片");
    return play;
  }
  app.get(
    "/api/tencent/play/:id/media.m3u8",
    allowed(async (req, reply, user) => {
      const { media } = active(req, user);
      if (!media.manifest) throw fail(404, "无此片源");
      return reply.type("application/vnd.apple.mpegurl").send(media.manifest);
    }),
  );
  app.get(
    "/api/tencent/play/:id/segment/:part",
    allowed(async (req, reply, user) => {
      const { media } = active(req, user),
        part = req.params.part;
      const url = media.manifest && /^\d{1,5}\.ts$/.test(part) && media.urls[Number.parseInt(part, 10)];
      if (!url) throw fail(404, "无此分段");
      return user.source.stream(url, req.headers.range, reply, true);
    }),
  );
  app.get(
    "/api/tencent/play/:id/media.mp4",
    allowed(async (req, reply, user) => {
      const { media } = active(req, user);
      if (media.ext !== "mp4") throw fail(404, "无此片源");
      return user.source.stream(media.urls, req.headers.range, reply);
    }),
  );
  app.post(
    "/api/tencent/play/:id/progress",
    { bodyLimit: 1024 },
    allowed(async (req, reply, user) => {
      const { item } = active(req, user);
      const { position, duration, ended } = req.body || {};
      if (!Number.isFinite(position) || position < 0 || !Number.isFinite(duration) || duration <= 0)
        throw fail(400, "无效的进度");
      const entry = {
        ...item,
        position: ended ? 0 : Math.min(position, duration),
        duration,
        played: !!ended,
      };
      await store.change(user.owner, (items) =>
        [entry, ...items.filter((i) => i.vid !== item.vid)].slice(0, 100),
      );
      return { ok: true };
    }),
  );
}
