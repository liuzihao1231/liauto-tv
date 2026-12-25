import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";

export const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
export const validVid = (x) => typeof x === "string" && /^[a-z0-9]{11}$/i.test(x);
export const validCid = (x) => typeof x === "string" && /^[a-z0-9]{15}$/i.test(x);
const run = promisify(execFile);
const script = fileURLToPath(new URL("./tencent.py", import.meta.url));
// Bound CPU use across sessions. Keep two additional three-clip batches
// in FIFO order instead of rejecting everyone after the first viewer.
let workers = 0;
const waiting = [];
async function resolveClip(resolve, path) {
  if (workers < 3) workers++;
  else {
    if (waiting.length >= 6) throw fail(429, "正在加载其他影片，请稍后再试");
    await new Promise((resume) => waiting.push(resume));
  }
  try {
    return await resolve(path);
  } finally {
    if (waiting.length) waiting.shift()();
    else workers--;
  }
}
async function extract(path) {
  try {
    const { stdout } = await run(process.env.TENCENT_PYTHON || "python3", ["-I", script, path], {
      env: { PATH: process.env.PATH, LANG: "C.UTF-8" },
      timeout: 24000,
      maxBuffer: 512 * 1024,
    });
    return JSON.parse(stdout).sources;
  } catch {
    throw fail(502, "暂未获取到公开片源，请稍后再试或在腾讯视频查看");
  }
}

const userAgent =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const mobile =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const channels = ["home", "tv", "movie", "doco", "cartoon", "variety"];
function image(raw) {
  try {
    const url = new URL(raw);
    if (!url.username && !url.password && !url.port && url.hostname.endsWith(".qpic.cn"))
      return "https://" + url.hostname + url.pathname + url.search;
  } catch {}
  return null;
}
function media(raw, base) {
  try {
    const url = new URL(raw, base);
    if (
      url.protocol === "https:" &&
      !url.port &&
      !url.username &&
      !url.password &&
      /(?:\.v\.smtcdns\.com|\.tc\.qq\.com|^lts[a-z0-9]+\.(?:qq|gtimg)\.com)$/i.test(url.hostname)
    )
      return url.href;
  } catch {}
  return null;
}
function field(source, key) {
  const part = source.match(new RegExp('(?:^|[,{])"?' + key + '"?:"((?:[^"\\\\]|\\\\.)*)"'))?.[1];
  if (!part) return "";
  try {
    return JSON.parse('"' + part + '"').slice(0, 640);
  } catch {
    return "";
  }
}
export function readChannel(html) {
  const cards = new Map();
  for (const raw of html.split(/(?=\{id:"[a-z0-9]{15}",type:"focus")/i).slice(0, 65)) {
    const m = raw
      .slice(0, 9000)
      .match(/cutJumpUrl:"https:\/\/v\.qq\.com\/x\/cover\/([a-z0-9]{15})(?:\/([a-z0-9]{11}))?\.html"/i);
    if (!m) continue;
    const [, cid, vid] = m;
    const name = field(raw, "mzTitle") || field(raw, "title");
    if (!name || cards.has(cid)) continue;
    const clip = field(raw, "playVid") || field(raw, "randomId").split("_")[0];
    cards.set(cid, {
      clip: validVid(clip) ? clip : "",
      id: cid,
      cid,
      vid: vid || "",
      name,
      author: field(raw, "subTitle"),
      image: image(field(raw, "coverPic")),
    });
  }
  return [...cards.values()];
}
export function parseLink(value) {
  const s = value.trim();
  if (validVid(s)) return { vid: s };
  if (validCid(s)) return { cid: s };
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port) return null;
  if (u.hostname === "m.v.qq.com" && u.pathname === "/x/m/play") {
    const cid = u.searchParams.get("cid"),
      vid = u.searchParams.get("vid");
    if (validCid(cid) || validVid(vid))
      return { cid: validCid(cid) ? cid : "", vid: validVid(vid) ? vid : "" };
  }
  if (u.hostname !== "v.qq.com") return null;
  const m = u.pathname.match(
    /^\/x\/(?:page\/([a-z0-9]{11})|cover\/([a-z0-9]{15})(?:\/([a-z0-9]{11}))?)\.html$/i,
  );
  return m ? { cid: m[2] || "", vid: m[1] || m[3] || "" } : null;
}

async function boundedText(r, limit) {
  if (!r.ok || !r.body) throw fail(502, "腾讯视频暂不可用");
  const chunks = [];
  let size = 0;
  for await (const chunk of r.body) {
    size += chunk.length;
    if (size > limit) throw fail(502, "片源信息过大");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
export function readPlaylist(text, base) {
  const urls = [];
  if (!text.startsWith("#EXTM3U") || !text.includes("#EXT-X-ENDLIST")) return null;
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      if (/^#EXT-X-(?:KEY|SESSION-KEY|BYTERANGE|MAP|STREAM-INF)|URI\s*=/i.test(line)) return null;
      if (
        /^#(?:EXTM3U|EXTINF|EXT-X-(?:TARGETDURATION|MEDIA-SEQUENCE|VERSION|DISCONTINUITY|ENDLIST|PLAYLIST-TYPE))\b/.test(
          line,
        )
      )
        lines.push(line.startsWith("#EXTINF:") ? line.split(",")[0] + "," : line);
    } else {
      const url = media(line, base);
      if (!url || urls.length >= 12000) return null;
      lines.push("segment/" + urls.length + ".ts");
      urls.push(url);
    }
  }
  return urls.length ? { urls, manifest: lines.join("\n") + "\n" } : null;
}
export function tencentSource(request = fetch, resolve = extract) {
  const cache = new Map();
  const get = (url, headers = {}, timeout = 9000) =>
    request(url, {
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
      headers: { "User-Agent": userAgent, Referer: "https://v.qq.com/", ...headers },
    });
  async function channel(k) {
    if (!channels.includes(k)) throw fail(400, "未知频道");
    if (cache.get(k)?.until > Date.now()) return cache.get(k).items;
    const r = await get("https://v.qq.com/" + (k === "home" ? "" : "channel/" + k));
    const items = readChannel(await boundedText(r, 3000000));
    cache.set(k, { items, until: Date.now() + 300000 });
    return items;
  }
  async function details({ cid = "", vid = "" }) {
    if ((!cid && !vid) || (cid && !validCid(cid)) || (vid && !validVid(vid)))
      throw fail(400, "请输入腾讯视频链接或视频编号");
    const url = "https://m.v.qq.com/x/m/play?" + (cid ? "cid=" + cid : "vid=" + vid);
    const text = await boundedText(await get(url, { "User-Agent": mobile }), 3000000);
    const title = text
      .match(/<title[^>]*>([^<]{1,200})<\/title>/i)?.[1]
      ?.replace(/^【腾讯视频】/, "")
      .trim();
    const name = title && title !== "腾讯视频" ? title : vid || cid;
    const ids = text.match(/"video_ids":\[([^\]]{0,60000})\]/)?.[1]?.match(/[a-z0-9]{11}/gi) || [];
    const cover =
      image(field(text, "new_pic_hz")) ||
      image(field(text, "pic496x280")) ||
      (vid ? "https://puui.qpic.cn/vpic_cover/" + vid + "/" + vid + "_hz.jpg/0" : null);
    const episodes = cid ? [...new Set(ids)] : [];
    if (vid && !episodes.includes(vid)) episodes.push(vid);
    if (!episodes.length) throw fail(404, "没有找到可选的分集，请粘贴具体单集链接");
    const publicClip =
      !cid &&
      text.includes('"drm":"0"') &&
      !/"(?:pay_status|drm)":"[1-9]|"(?:isPayForKnowledge|is_superdemand)":true/.test(text);
    return { cid, name, image: cover, episodes, publicClip };
  }
  // Some Tencent hosts return a redirect to a per-region CDN. Validate
  // every hop and send only playback headers, never the browser session.
  async function cdn(url, options) {
    for (let n = 0; n < 4 && media(url); n++) {
      const r = await request(url, { ...options, redirect: "manual" });
      if (![301, 302, 303, 307, 308].includes(r.status)) return r;
      await r.body?.cancel();
      const next = r.headers.get("location");
      if (!next) break;
      url = media(next, url);
    }
    throw fail(502, "无法访问腾讯视频分发节点");
  }
  // A successful manifest can still be followed by an unusably slow
  // media stream. Probe a small prefix, never cache or expose upstream keys.
  async function usable(url) {
    try {
      const r = await cdn(url, {
        headers: { "User-Agent": userAgent, Referer: "https://v.qq.com/", Range: "bytes=0-32767" },
        signal: AbortSignal.timeout(4500),
      });
      if (
        !r.ok ||
        !r.body ||
        !/^(video\/|application\/octet-stream)/i.test(r.headers.get("content-type") || "")
      ) {
        await r.body?.cancel();
        return false;
      }
      let size = 0;
      for await (const chunk of r.body) {
        size += chunk.length;
        if (size >= 32768) return true;
      }
      return size > 0;
    } catch {
      return false;
    }
  }
  async function choose(urls) {
    // Try two independent locations. Preserve order for subsequent requests.
    const results = await Promise.all(urls.slice(0, 2).map(usable));
    const i = results.indexOf(true);
    if (i < 0) throw fail(422, "这条视频的片源暂不可用，请换一条。");
    return i;
  }
  async function prepare({ cid, vid }, quality) {
    if (!validVid(vid) || (cid && !validCid(cid))) throw fail(400, "无效视频编号");
    const formats = (await resolveClip(resolve, (cid ? "cover/" + cid : "page") + "/" + vid)).filter((x) =>
      media(x.url),
    );
    const heights = [...new Set(formats.map((x) => Number(x.height) || 0))].sort((a, b) => b - a);
    if (quality && heights.includes(quality)) heights.unshift(...heights.splice(heights.indexOf(quality), 1));
    const qualities = heights.map((id) => ({ id, name: id ? id + "P" : "自动" }));
    for (const height of heights) {
      const rank = (x) => (new URL(x.url).hostname.endsWith(".v.smtcdns.com") ? 0 : 1);
      const sources = formats
        .filter((x) => (Number(x.height) || 0) === height)
        .sort((a, b) => rank(a) - rank(b));
      const direct = sources.filter((x) => !x.hls).map((x) => x.url);
      if (direct.length) {
        direct.unshift(...direct.splice(await choose(direct), 1));
        return { urls: direct, ext: "mp4", quality: height, qualities };
      }
      const lists = await Promise.all(
        sources.slice(0, 4).map(async (f) => {
          try {
            const response = await cdn(f.url, {
              headers: { "User-Agent": userAgent, Referer: "https://v.qq.com/" },
              signal: AbortSignal.timeout(3500),
            });
            return readPlaylist(await boundedText(response, 1200000), response.url || f.url);
          } catch {
            return null;
          }
        }),
      );
      const first = lists.find(Boolean);
      if (first) {
        const equivalents = lists.filter((list) => list?.manifest === first.manifest);
        const winner = await choose(equivalents.map((v) => v.urls[0]));
        equivalents.unshift(...equivalents.splice(winner, 1));
        return {
          manifest: first.manifest,
          urls: first.urls.map((_, i) => [...new Set(equivalents.map((list) => list.urls[i]))]),
          ext: "m3u8",
          quality: height,
          qualities,
        };
      }
    }
    throw fail(422, "这条视频暂时没有可用的免费片源。");
  }
  async function stream(urls, range, reply, segment = false) {
    if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw fail(416, "无效的播放区间");
    for (const url of urls) {
      if (!media(url)) continue;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6500);
      let r;
      try {
        r = await cdn(url, {
          headers: {
            "User-Agent": userAgent,
            Referer: "https://v.qq.com/",
            "Accept-Encoding": "identity",
            ...(range ? { Range: range } : {}),
          },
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
        !/^(?:video\/|application\/octet-stream)/i.test(r.headers.get("content-type") || "")
      ) {
        await r.body?.cancel();
        continue;
      }
      reply
        .code(r.status)
        .type(segment ? "video/mp2t" : "video/mp4")
        .header("Accept-Ranges", "bytes");
      for (const k of ["content-length", "content-range"])
        if (r.headers.has(k)) reply.header(k, r.headers.get(k));
      const body = Readable.fromWeb(r.body);
      reply.raw.once("close", () => body.destroy());
      return reply.send(body);
    }
    throw fail(502, "腾讯视频地址已失效，请重新打开");
  }
  return { channel, details, prepare, stream };
}
