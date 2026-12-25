import { dashSource } from "./dash.js";
import { Readable } from "node:stream";

export const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const www = "https://www.bilibili.com/";
const api = "https://api.bilibili.com/x/";
const passport = "https://passport.bilibili.com/x/passport-login/web/qrcode/";
const userAgent =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const allowed = new Set([
  "buvid3",
  "b_nut",
  "buvid4",
  "DedeUserID",
  "DedeUserID__ckMd5",
  "SESSDATA",
  "bili_jct",
  "sid",
]);
const headers = (referer = www) => ({ "User-Agent": userAgent, Referer: referer });
const clean = (value) =>
  String(value || "")
    .replace(/<[^>]+>/g, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"');
export const bv = (value) => typeof value === "string" && /^BV[a-zA-Z0-9]{10}$/.test(value);
function cover(value) {
  try {
    const url = new URL(value, www);
    if (url.hostname.endsWith(".hdslb.com") && !url.username && !url.password && !url.port)
      return "https://" + url.hostname + url.pathname;
  } catch {}
  return null;
}
function seconds(value) {
  if (!value) return 0;
  return (
    String(value)
      .split(":")
      .reduce((s, n) => 60 * s + Number(n), 0) || 0
  );
}
export function card(v) {
  const bvid = v.bvid || v.history?.bvid || v.archive?.bvid;
  if (!bv(bvid)) return null;
  const page = Number(v.history?.page) || 1;
  return {
    bili: true,
    id: bvid + "-" + page,
    bvid,
    page,
    name: clean(v.title),
    image: cover(v.pic || v.cover),
    author: clean(v.owner?.name || v.author || v.author_name),
    duration: seconds(v.duration) * 1000,
    position: Math.max(0, v.progress || 0) * 1000,
    played: v.progress === -1,
  };
}
function cookies(response, seed = {}) {
  const result = { ...seed };
  for (const line of response.headers.getSetCookie()) {
    const part = line.split(";")[0],
      i = part.indexOf("="),
      name = part.slice(0, i),
      value = part.slice(i + 1);
    if (allowed.has(name) && value && !/[\r\n;]/.test(value)) result[name] = value;
  }
  return result;
}
function sources(entry) {
  const urls = [];
  for (const raw of [
    entry.url ?? entry.baseUrl ?? entry.base_url,
    ...(entry.backup_url ?? entry.backupUrl ?? []),
  ]) {
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:" || u.username || u.password) continue;
      if (!u.port && /\.(bilivideo\.com|bilivideo\.cn)$/.test(u.hostname)) urls.unshift(u.href);
      else if (u.hostname.endsWith(".edge.mountaintoys.cn") && u.port === "4483") urls.push(u.href);
    } catch {}
  }
  return [...new Set(urls)].slice(0, 4);
}

// Only call fixed Bilibili services. Credentials never accompany CDN requests.
export function biliClient(request = fetch) {
  async function get(url, options = {}) {
    try {
      return await request(url, { redirect: "error", signal: AbortSignal.timeout(14000), ...options });
    } catch {
      throw fail(502, "连接 B 站超时，请稍后再试");
    }
  }
  async function json(path, params, jar = {}, login = false) {
    const url = new URL(path, login ? passport : api);
    url.search = new URLSearchParams(params);
    const h = headers(path.startsWith("web-interface/search/") ? "https://search.bilibili.com/" : www);
    const cookie = Object.entries(jar)
      .filter(([name]) => allowed.has(name))
      .map(([name, value]) => name + "=" + value)
      .join("; ");
    if (cookie) h.Cookie = cookie;
    const r = await get(url, { headers: h });
    const result = await r.json().catch(() => null);
    if (result?.code === -101) throw fail(409, "B 站授权已失效，请重新绑定");
    if (!r.ok || result?.code !== 0 || !result.data) {
      if ([-404, 62002, 62012].includes(result?.code)) throw fail(404, "视频已失效或不可见");
      throw fail(502, "B 站暂时无法提供此内容，请稍后重试");
    }
    return { data: result.data, jar: login ? cookies(r, jar) : undefined };
  }
  const read = async (path, params, jar) => (await json(path, params, jar)).data;
  async function visit() {
    const r = await get(www, { headers: headers() });
    await r.body?.cancel();
    return cookies(r);
  }
  // Require the exact interval. An ignored Range would otherwise join an
  // entire track onto the preceding fragment and break the decode timeline.
  async function fragment(urls, { from, to }, index = false) {
    for (const url of urls) {
      let r;
      try {
        r = await get(url, {
          headers: { ...headers(), "Accept-Encoding": "identity", Range: "bytes=" + from + "-" + to },
          signal: AbortSignal.timeout(index ? 4500 : 25000),
        });
        const size = to - from + 1;
        if (
          r.status === 206 &&
          r.headers.get("content-range")?.startsWith("bytes " + from + "-" + to + "/") &&
          Number(r.headers.get("content-length")) === size &&
          /^(?:video\/mp4|audio\/mp4|application\/octet-stream)\b/i.test(r.headers.get("content-type") || "")
        ) {
          if (!index) return r.body;
          const bytes = Buffer.from(await r.arrayBuffer());
          if (bytes.length === size) return bytes;
        }
      } catch {
        /* another CDN may still be available */
      }
      await r?.body?.cancel().catch(() => {});
    }
    throw fail(502, "B 站分段加载失败");
  }
  function sendStream(body, reply) {
    const stream = Readable.fromWeb(body);
    reply.raw.once("close", () => stream.destroy());
    return reply.send(stream);
  }
  return {
    visit,
    async qr() {
      const { data, jar } = await json("generate", {}, await visit(), true);
      if (!/^https:\/\/(account|passport)\.bilibili\.com\//.test(data.url) || !data.qrcode_key)
        throw fail(502, "B 站登录码暂不可用");
      return { url: data.url, key: data.qrcode_key, jar };
    },
    async poll(flow) {
      const { data, jar } = await json("poll", { qrcode_key: flow.key }, flow.jar, true);
      if (data.code === 86101) return { state: "waiting" };
      if (data.code === 86090) return { state: "scanned" };
      if (data.code === 86038) throw fail(410, "二维码已失效，请刷新");
      if (data.code !== 0 || !jar.SESSDATA) throw fail(502, "B 站未完成授权，请重新扫码");
      const user = await read("web-interface/nav", {}, jar);
      if (!user.isLogin || !user.mid || !user.uname || String(user.mid) !== jar.DedeUserID)
        throw fail(409, "B 站登录已失效，请重新扫码");
      return { state: "bound", name: user.uname, mid: String(user.mid), jar };
    },
    async list(view, term, page, cursor, jar) {
      let rows = [],
        next = "";
      if (view === "history") {
        const [max, view_at] = cursor.split(":");
        const data = await read(
          "web-interface/history/cursor",
          { type: "archive", ps: 24, ...(max ? { max, view_at, business: "archive" } : {}) },
          jar,
        );
        rows = data.list || [];
        if (rows.length && data.cursor?.max && data.cursor?.view_at)
          next = data.cursor.max + ":" + data.cursor.view_at;
      } else if (view === "search") {
        const id = term.match(/(?:^|\/)(BV[a-zA-Z0-9]{10})(?:[?/#\s]|$)/)?.[1];
        if (id) rows = [await read("web-interface/view", { bvid: id }, jar)];
        else {
          const data = await read(
            "web-interface/search/type",
            { search_type: "video", keyword: term, page },
            jar,
          );
          rows = data.result || [];
          if (page < data.numPages) next = String(page + 1);
        }
      } else if (view === "feed") {
        const data = await read(
          "web-interface/index/top/feed/rcmd",
          { ps: 24, version: 1, fresh_idx: page, fresh_idx_1h: page },
          jar,
        );
        rows = (data.item || []).filter((item) => item.goto === "av" && !item.is_ad);
        if (rows.length) next = String(page + 1);
      } else {
        const data = await read("web-interface/popular", { pn: page, ps: 24 }, jar);
        rows = data.list || [];
        if (rows.length && !data.no_more) next = String(page + 1);
      }
      const items = rows.map(card).filter(Boolean);
      return { items: [...new Map(items.map((i) => [i.id, i])).values()], next };
    },
    async prepare(bvid, page, qn, jar, mp4Only = false) {
      const info = await read("web-interface/view", { bvid }, jar);
      const parts = (info.pages || []).map((p) => ({ page: p.page, name: clean(p.part), cid: p.cid }));
      const part = parts.find((p) => p.page === page);
      if (!part || info.bvid !== bvid) throw fail(404, "找不到这个分 P");
      const partsList = parts.map(({ name, page }) => ({ name, page }));
      if (!mp4Only) {
        try {
          const d = await read("player/playurl", { bvid, cid: part.cid, fnval: 16, fnver: 0, qn }, jar);
          if (d.dash && !d.is_preview && !d.drm_tech_type) {
            const source = await dashSource(d, qn, sources, (urls, index) => fragment(urls, index, true));
            return {
              ...source,
              parts: partsList,
              item: { ...card(info), page, id: bvid + "-" + page, duration: d.timelength },
            };
          }
        } catch (err) {
          if (err.statusCode === 409 || err.statusCode === 404) throw err;
          // Some titles or networks expose only a progressive source.
        }
      }
      const data = await read("player/playurl", { bvid, cid: part.cid, fnval: 1, fnver: 0, qn }, jar);
      if (data.is_preview || !/^mp4/.test(data.format) || data.durl?.length !== 1)
        throw fail(422, "当前账号没有可用的 MP4 片源，请在 B 站 App 查看播放权限");
      const urls = sources(data.durl[0]);
      if (!urls.length) throw fail(502, "B 站暂未提供可用的视频地址");
      const qualities = (data.accept_quality || [data.quality]).map((id, i) => ({
        id,
        name: data.accept_description?.[i] || String(id),
      }));
      const item = { ...card(info), page, id: bvid + "-" + page, duration: data.timelength || 0 };
      return {
        urls,
        item,
        quality: data.quality,
        qualities,
        parts: partsList,
      };
    },
    async segment(track, index, reply) {
      const bounds = track.segments[index];
      if (!bounds) throw fail(404, "没有此分段");
      const body = await fragment(track.urls, bounds);
      reply
        .type(track.codecs.startsWith("avc") ? "video/mp4" : "audio/mp4")
        .header("Content-Length", bounds.to - bounds.from + 1);
      return sendStream(body, reply);
    },
    async stream(urls, req, reply) {
      const range = req.headers.range;
      if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw fail(416, "无效的播放区间");
      for (const url of urls) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        let r;
        try {
          r = await get(url, {
            headers: { ...headers(), "Accept-Encoding": "identity", ...(range ? { Range: range } : {}) },
            signal: controller.signal,
          });
        } catch {
          continue;
        } finally {
          clearTimeout(timer);
        }
        if (
          ![200, 206].includes(r.status) ||
          !r.body ||
          !/^video\/mp4|^application\/octet-stream/i.test(r.headers.get("content-type") || "")
        ) {
          await r.body?.cancel();
          continue;
        }
        reply.code(r.status).type("video/mp4").header("Accept-Ranges", "bytes");
        for (const name of ["content-length", "content-range"])
          if (r.headers.has(name)) reply.header(name, r.headers.get(name));
        return sendStream(r.body, reply);
      }
      throw fail(502, "B 站视频地址已失效，请重新打开视频");
    },
  };
}
