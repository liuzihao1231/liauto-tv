import { randomBytes } from "node:crypto";
import {
  fail,
  media,
  transport,
  boundedText,
  readPlaylist,
  userAgent,
  mobile,
  validVid,
} from "./tencentSource.js";

const origin = "https://jx.lxyy.club";
const unavailable = () => fail(422, "LX 暂无可用的公开片源，请更换线路或稍后重试");
const demo = ["v_15rhwsbo3d4", "v_1frfem0b7p8"];
export const iqId = (id) => typeof id === "string" && /^v_[a-z0-9]{6,24}$/.test(id);
export function iqLink(text) {
  try {
    const url = new URL(text);
    const id = url.pathname.match(/^\/(v_[a-z0-9]{6,24})\.html$/)?.[1];
    if (
      /^https?:$/.test(url.protocol) &&
      /^(www|m)\.iqiyi\.com$/.test(url.host) &&
      !url.username &&
      !url.password &&
      id
    )
      return { vid: id, cid: "" };
  } catch {}
  return null;
}
function https(raw, host) {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" && !u.username && !u.password && !u.port && host.test(u.hostname)) return u;
  } catch {}
}
function iqMedia(raw) {
  return https(raw, /^[a-z0-9-]+\.inter\.71edge\.com$/)?.href;
}
function txMedia(raw) {
  const redirect = https(raw, /^svip\.tyghyj\.com$/);
  if (redirect?.pathname.startsWith("/wug/cloud/flv/")) return redirect.href;
  return media(raw);
}
export function lxSource(request = fetch) {
  const iq = transport(request, iqMedia, "https://www.iqiyi.com/");
  const tx = transport(request, txMedia);
  const text = async (url, timeout, headers, init = {}, limit = 650000) =>
    boundedText(
      await request(url, {
        ...init,
        signal: AbortSignal.timeout(timeout),
        redirect: "error",
        headers: { "User-Agent": userAgent, ...headers },
      }),
      limit,
    );
  async function details({ vid }) {
    if (!iqId(vid)) throw fail(400, "请输入爱奇艺单集链接");
    const link = "https://m.iqiyi.com/" + vid + ".html";
    const page = await text(link, 8000, { "User-Agent": mobile }, {}, 3000000);
    const raw = page.match(/"loadInfo":(\{[^{}]{1,16000}\})/)?.[1];
    const data = raw && JSON.parse(raw);
    if (
      !data ||
      (data.videoUrl !== link && data.videoUrl !== link.slice(6)) ||
      data.purchaseType !== 0 ||
      !data.videoName ||
      /"bossStatus":[1-9]/.test(page)
    )
      throw fail(422, "无法确认这集可公开播放，请换一个爱奇艺免费单集链接");
    const image = https(new URL(data.imageUrl || "/", link).href, /^[a-z0-9-]+\.iqiyipic\.com$/)?.href;
    return {
      name: String(data.videoName).split("#")[0].trim().slice(0, 140),
      image,
      duration: Number(data.duration) * 1000 || 0,
      cid: "",
      vid,
      episodes: [vid],
    };
  }
  async function channel(view) {
    if (view !== "home") throw fail(400, "未知频道");
    const results = await Promise.allSettled(demo.map((vid) => details({ vid })));
    return results
      .filter((r) => r.status === "fulfilled")
      .map(({ value }) => ({ ...value, id: value.vid, author: "公开样片" }));
  }
  // No WebView or third-party scripts. A fresh anonymous request carries only
  // the canonical public episode URL and LX's own short-lived page parameters.
  async function resolve(vid, isIq) {
    if (!(isIq ? iqId(vid) : validVid(vid))) throw fail(400, "无效单集");
    const url = (isIq ? "https://www.iqiyi.com/" : "https://v.qq.com/x/page/") + vid + ".html";
    const caller = origin + "/index.php?url=" + url;
    const page = await text(caller, 7500, {});
    const attrs = Object.fromEntries(
      [...page.matchAll(/data-(public|video|code|player-page)="([^"]{1,4096})"/g)].map((m) => [m[1], m[2]]),
    );
    const code = isIq ? "iqiyi" : "qq";
    if (attrs.public !== "1" || attrs.video !== url || attrs.code !== code || !attrs["player-page"])
      throw unavailable();
    const data = JSON.parse(
      await text(
        origin + "/public.php",
        32000,
        { "Content-Type": "application/json", Origin: origin, Referer: caller },
        {
          method: "POST",
          body: JSON.stringify({
            url,
            code,
            browser: randomBytes(16).toString("hex"),
            player_page: attrs["player-page"],
            interface: "",
            excluded: [],
            caller,
          }),
        },
      ),
    );
    if (
      data.success !== true ||
      typeof data.url !== "string" ||
      data.url.length > 12000 ||
      data.drm ||
      data.encrypted
    )
      throw unavailable();
    const delivery = isIq ? iq : tx,
      validate = isIq ? iqMedia : txMedia;
    const result = { quality: 0, qualities: [{ id: 0, name: "LX" }], stream: delivery.stream };
    if (data.format === "hls") {
      const list = https(data.url, /^jx\.lxyy\.club$/);
      if (list?.pathname !== "/aibox-hls.php" || !list.searchParams.has("ticket")) throw unavailable();
      const raw = await text(list.href, 9500, { Referer: caller }, {}, 3000000);
      const hls = readPlaylist(raw, list.href, validate);
      if (!hls) throw unavailable();
      await delivery.choose([hls.urls[0]]);
      return { ...result, ext: "m3u8", manifest: hls.manifest, urls: hls.urls.map((url) => [url]) };
    }
    const direct = validate(data.url);
    if (data.format !== "native" || !direct || !/\.mp4$/i.test(new URL(direct).pathname)) throw unavailable();
    await delivery.choose([direct]);
    return { ...result, ext: "mp4", urls: [direct] };
  }
  let active = 0;
  async function prepare(vid, isIq) {
    if (active >= 3) throw fail(429, "LX 线路忙，请稍后重试");
    active++;
    try {
      return await resolve(vid, isIq);
    } catch (e) {
      if (e.statusCode === 422) throw e;
      throw unavailable();
    } finally {
      active--;
    }
  }
  return { channel, details, prepare };
}
