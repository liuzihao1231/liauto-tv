import { lxSource, iqLink, iqId } from "./lx.js";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { historyRoot, listStore } from "./dramaHistory.js";
import { fail, parseLink, validCid, validVid, tencentSource } from "./tencentSource.js";

export function installTencent(app, { origin, source = tencentSource(), lx = lxSource() }) {
  installCatalog(app, origin, source, lx, false);
  installCatalog(app, origin, lx, lx, true);
}
function installCatalog(app, origin, source, lx, isIq) {
  const platform = isIq ? "iqiyi" : "tencent",
    prefix = "/api/" + platform;
  const validId = isIq ? iqId : validVid;
  const store = listStore(join(historyRoot(), platform));
  const sessions = new WeakMap();
  function account(req) {
    if (!req.viewer?.account || req.viewer.account.id !== req.member) throw fail(403, "请先登录家庭账户");
    const owner = createHash("sha256")
      .update(JSON.stringify([origin, req.viewer.uid, req.member]))
      .digest("hex");
    if (!sessions.has(req.viewer)) sessions.set(req.viewer, new Map());
    return { owner, plays: sessions.get(req.viewer) };
  }
  const allowed = (handler) => async (req, reply) => {
    try {
      return await handler(req, reply, account(req));
    } catch (err) {
      if (err.statusCode) throw err;
      throw fail(502, isIq ? "暂时无法连接爱奇艺，请稍后重试" : "暂时无法连接腾讯视频，请稍后重试");
    }
  };
  app.get(
    prefix + "/items",
    allowed(async (req, reply, { owner }) => {
      const { view = "home", query = "" } = req.query;
      if (typeof query !== "string" || query.length > 600) throw fail(400, "搜索内容过长");
      const saved = await store.list(owner);
      if (view === "resume") return { items: saved.filter((item) => !item.played) };
      if (isIq && view !== "search") return { items: await source.channel(view) };
      if (view === "clips") {
        const lists = await Promise.allSettled(["home", "doco", "tv", "movie"].map(source.channel));
        const clips = lists
          .flatMap((v) => v.value || [])
          .filter((i) => i.clip)
          .map((i) => ({
            id: i.clip,
            vid: i.clip,
            name: i.name,
            image: i.image,
            author: "片段 · " + i.author,
          }));
        return { items: [...new Map(clips.map((i) => [i.id, i])).values()] };
      }
      if (view === "search") {
        const link = isIq ? iqLink(query) : parseLink(query);
        if (isIq && !link) throw fail(400, "请粘贴 www.iqiyi.com 或 m.iqiyi.com 的单集链接");
        if (link) {
          const detail = await source.details(link);
          return {
            items: [
              {
                id: link.cid || link.vid,
                cid: link.cid || "",
                vid: link.vid || "",
                name: detail.name,
                image: detail.image,
              },
            ],
          };
        }
        if (!query.trim() || /:\/\//.test(query)) throw fail(400, "请输入腾讯视频单集、专辑链接或片名");
        const catalogs = await Promise.allSettled(
          ["home", "tv", "movie", "doco", "cartoon", "variety"].map(source.channel),
        );
        const items = catalogs
          .flatMap((r) => r.value || [])
          .filter((x) => (x.name + x.author).toLowerCase().includes(query.trim().toLowerCase()));
        return { items: [...new Map(items.map((v) => [v.id, v])).values()] };
      }
      return { items: await source.channel(view) };
    }),
  );
  app.get(
    prefix + "/details",
    allowed(async (req, reply, { owner }) => {
      const { cid, vid } = req.query;
      if (
        isIq
          ? cid || !validId(vid)
          : (!validCid(cid) && !validVid(vid)) || (cid && !validCid(cid)) || (vid && !validVid(vid))
      )
        throw fail(400, "无效链接");
      const detail = await source.details({ cid, vid });
      const last = (await store.list(owner)).find((i) => (cid ? i.cid === cid : i.vid === vid));
      return { ...detail, last };
    }),
  );
  app.post(
    prefix + "/prepare",
    { bodyLimit: 1024 },
    allowed(async (req, reply, { owner, plays }) => {
      const { cid = "", vid, quality = 0, line = isIq ? "lx" : "direct" } = req.body || {};
      if (
        !validId(vid) ||
        typeof cid !== "string" ||
        (cid && (isIq || !validCid(cid))) ||
        !Number.isInteger(quality) ||
        (line !== "lx" && (isIq || line !== "direct"))
      )
        throw fail(400, "无效分集");
      const detail = await source.details({ cid, vid });
      const number = detail.episodes.indexOf(vid) + 1;
      if (!number) throw fail(404, "找不到这一集");
      if (line === "lx" && !isIq) {
        const clip = cid ? await source.details({ vid }) : detail;
        if (!clip.publicClip) throw fail(422, "无法确认这集可公开播放，请改用腾讯原线路");
      }
      const media = line === "lx" ? await lx.prepare(vid, isIq) : await source.prepare({ cid, vid }, quality);
      const item = {
        id: (isIq ? "iq-" : "tx-") + vid,
        cid,
        vid,
        platform,
        name: detail.name,
        image: detail.image,
        number,
        count: detail.episodes.length,
      };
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
        libmediaUrl: prefix + "/play/" + id + "/media." + media.ext,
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
    prefix + "/play/:id/media.m3u8",
    allowed(async (req, reply, user) => {
      const { media } = active(req, user);
      if (!media.manifest) throw fail(404, "无此片源");
      return reply.type("application/vnd.apple.mpegurl").send(media.manifest);
    }),
  );
  app.get(
    prefix + "/play/:id/segment/:part",
    allowed(async (req, reply, user) => {
      const { media } = active(req, user),
        part = req.params.part;
      const url = media.manifest && /^\d{1,5}\.ts$/.test(part) && media.urls[Number.parseInt(part, 10)];
      if (!url) throw fail(404, "无此分段");
      return (media.stream || source.stream)(url, req.headers.range, reply, true);
    }),
  );
  app.get(
    prefix + "/play/:id/media.mp4",
    allowed(async (req, reply, user) => {
      const { media } = active(req, user);
      if (media.ext !== "mp4") throw fail(404, "无此片源");
      return (media.stream || source.stream)(media.urls, req.headers.range, reply);
    }),
  );
  app.post(
    prefix + "/play/:id/progress",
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
        [entry, ...items.filter((i) => (item.cid ? i.cid !== item.cid : i.vid !== item.vid))].slice(0, 100),
      );
      return { ok: true };
    }),
  );
}
