import { installTencent } from "./tencent.js";
import { installBili } from "./bili.js";
import { readFileSync } from "node:fs";
import { phoneRegistry } from "./phones.js";
import { household } from "./household.js";
import { installPairing } from "./pairing.js";
import { rememberedDevices, rememberSeconds } from "./remember.js";
import { installFamily } from "./family.js";
import { installDrama } from "./drama.js";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";

const key = () => randomBytes(16).toString("hex");
const lifetime = 7 * 86400;
const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode });
function id(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(value))
    throw failure(400, "无效的媒体编号");
  return value;
}

function card(item) {
  const episode = item.Type === "Episode";
  return {
    id: item.Id,
    name: episode ? [item.SeriesName, item.Name].filter(Boolean).join(" · ") : item.Name,
    type: item.Type,
    folder: !!item.IsFolder || ["Series", "Season", "CollectionFolder", "BoxSet"].includes(item.Type),
    image: item.ImageTags?.Primary ? "/api/emby/image/" + item.Id : null,
    year: item.ProductionYear,
    season: item.ParentIndexNumber,
    number: item.IndexNumber,
    duration: Math.round((item.RunTimeTicks || 0) / 10000),
    position: Math.round((item.UserData?.PlaybackPositionTicks || 0) / 10000),
    played: !!item.UserData?.Played,
  };
}

// Only relay references returned by Emby for this item. Never accept a URL from the browser.
export function rewritePlaylist(text, base, play) {
  if (!text.trimStart().startsWith("#EXTM3U")) throw failure(502, "Emby 未返回播放列表");
  const entries = [];
  const segment = (link) => {
    const url = new URL(link, base);
    const prefix = new URL(base).pathname.replace(/[^/]+$/, "");
    if (
      url.origin !== new URL(base).origin ||
      !url.pathname.toLowerCase().startsWith(prefix.toLowerCase()) ||
      !/\.(ts|mp4|m4s|aac)$/i.test(url.pathname)
    )
      throw failure(502, "分片地址不受支持");
    for (const k of [...url.searchParams.keys()]) {
      if (/^(api_key|x-emby-token|token)$/i.test(k)) url.searchParams.delete(k);
    }
    const index = entries.push(url) - 1;
    return "/api/emby/play/" + play.key + "/segment/" + index + "." + url.pathname.split(".").pop();
  };
  const output = text
    .split(/\r?\n/)
    .map((line) => {
      if (!line) return "";
      if (!line.startsWith("#")) return segment(line.trim());
      return line.replace(/URI="([^"]+)"/g, (_, link) => 'URI="' + segment(link) + '"');
    })
    .join("\n");
  play.segments = entries;
  return output;
}

export function installEmby(app, baseUrl = process.env.EMBY_URL) {
  const sessions = new Map();
  const attempts = new Map();
  const root = baseUrl?.replace(/\/+$/, "").replace(/\/emby$/i, "") + "/emby";
  const devices = rememberedDevices(root);
  const phones =
    process.env.PHONE_ONLY === "true"
      ? phoneRegistry(root, process.env.PHONE_SECRET_FILE, process.env.PLAYER_PUBLIC_URL)
      : null;
  if (phones && !baseUrl) throw Error("手机密钥模式必须配置 Emby");
  const unlock = !phones && baseUrl && household(root);
  const restoring = new Map();
  const sessionId = (req) =>
    req.headers.cookie?.match(/(?:^|;\s*)liauto_session=([a-f0-9]{32}(?:[a-f0-9]{32})?)(?:;|$)/)?.[1];
  const clearCookie = "liauto_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0";
  const profile = (s) => ({
    enabled: !!baseUrl,
    ...(phones
      ? { pairing: true, phoneOnly: true, bili: true, tencent: true, iqiyi: true }
      : unlock
        ? { pairing: true }
        : {}),
    family: !!s,
    drama: !!(baseUrl && process.env.DRAMA_URL),
    user: s?.account?.name || s?.name || null,
    ...(s?.account ? { account: s.account } : {}),
    local: !baseUrl || !!s?.local,
  });
  const expire = () => {
    for (const [k, s] of sessions) if (s.expires <= Date.now()) sessions.delete(k);
    for (const [k, v] of attempts) if (v.until <= Date.now()) attempts.delete(k);
  };
  const timer = setInterval(expire, 60000);
  if (baseUrl) {
    const cleanup = setInterval(
      () => devices.prune().catch(() => app.log.warn("无法清理过期设备")),
      86400000,
    );
    cleanup.unref();
    app.addHook("onClose", async () => clearInterval(cleanup));
  }
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
  app.decorateRequest("viewer", null);
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      .header("X-Frame-Options", "DENY");
    const route = req.routeOptions.url || "";
    if (!/^\/(api|hls|cache)\//.test(route)) return;
    reply.header("Cache-Control", "private, no-store");
    if (!baseUrl) return;
    if (
      req.method === "POST" &&
      (["cross-site", "same-site"].includes(req.headers["sec-fetch-site"]) ||
        !req.headers["content-type"]?.startsWith("application/json"))
    ) {
      return reply.code(403).send({ error: "请从本站提交" });
    }
    if (route === "/api/health") return;
    if (route === "/api/login" || route === "/api/logout" || route.startsWith("/api/pair/")) return;
    const sid = sessionId(req);
    let s = sessions.get(sid);
    if (s && s.expires <= Date.now()) {
      sessions.delete(sid);
      s = null;
    }
    if (sid?.length === 64 && (!s || Date.now() - s.checked >= 3600000)) {
      if (!restoring.has(sid))
        restoring.set(
          sid,
          restore(sid, s).finally(() => restoring.delete(sid)),
        );
      s = await restoring.get(sid);
    }
    if (s && phones && (!s.account || route === "/api/session")) s.account = await phones.account(s.phone);
    if (s && phones && (!s.account || !(await phones.has(s.phone)))) {
      await forget(sid);
      s = null;
    }
    if (s) req.viewer = s;
    else if (sid && route === "/api/session") reply.header("Set-Cookie", clearCookie);
    if (route === "/api/session") return;
    if (!req.viewer) return reply.code(401).send({ error: "请重新登录 Emby" });
    if (
      !s.local &&
      !route.startsWith("/api/emby/") &&
      !route.startsWith("/api/drama/") &&
      !route.startsWith("/api/bili/") &&
      !route.startsWith("/api/tencent/") &&
      !route.startsWith("/api/iqiyi/") &&
      route !== "/api/profiles" &&
      route !== "/api/profiles/:id/avatar"
    )
      return reply.code(403).send({ error: "该账号没有本地目录权限" });
  });
  app.get("/api/session", async (req) => profile(req.viewer));
  if (!baseUrl) return;
  const family = installFamily(app);
  if (phones)
    installBili(app, {
      key: Buffer.from(JSON.parse(readFileSync(process.env.PHONE_SECRET_FILE, "utf8")).key, "base64"),
      origin: root,
    });
  if (phones) installTencent(app, { origin: root });
  installDrama(app, process.env.DRAMA_URL);

  const endpoint = (path, query = {}) => new URL(root + path + "?" + new URLSearchParams(query));
  async function upstream(s, url, { body, stream, range, signal } = {}) {
    const headers = {
      Authorization:
        'Emby Client="Liauto TV", Device="Browser", DeviceId="' +
        s.device +
        '", Version="1.0.0"' +
        (s.uid ? ', UserId="' + s.uid + '"' : ""),
      "Accept-Encoding": "identity",
    };
    if (s.token) headers["X-Emby-Token"] = s.token;
    if (body) headers["Content-Type"] = "application/json";
    if (range) headers.Range = range;
    let res;
    try {
      res = await fetch(url, {
        headers,
        redirect: "error",
        signal: signal || AbortSignal.timeout(20000),
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
      });
    } catch {
      throw failure(502, "无法连接 Emby，请稍后重试");
    }
    if (res.status === 401 && s.token && sessions.has(s.sid)) await forget(s.sid);
    if (!res.ok) {
      await res.body?.cancel();
      if (!s.token && res.status < 500) throw failure(401, "账号或密码错误，或账号被限制");
      throw failure(
        [401, 403, 404, 416].includes(res.status) ? res.status : 502,
        res.status === 401 ? "登录已过期" : "Emby 无法提供此内容，请检查权限或转码设置",
      );
    }
    if (stream) return res;
    if (res.status === 204) return null;
    try {
      return await res.json();
    } catch {
      throw failure(502, "Emby 响应异常，请检查服务地址");
    }
  }

  function cache(s) {
    if (!sessions.has(s.sid) && sessions.size >= 128) sessions.delete(sessions.keys().next().value);
    sessions.set(s.sid, s);
  }
  async function forget(sid) {
    if (!sid) return;
    sessions.delete(sid);
    await devices.forget(sid);
  }
  function applyPolicy(s, user) {
    if (
      !user ||
      user.Id !== s.uid ||
      user.Policy?.IsDisabled ||
      (process.env.REQUIRE_REMOTE_ACCESS === "true" && user.Policy?.EnableRemoteAccess === false)
    )
      throw failure(403, "账号已停用或未获远程访问权限");
    s.name = user.Name;
    s.local =
      !!user.Policy?.IsAdministrator ||
      (process.env.LOCAL_USERS || "")
        .split(",")
        .map((x) => x.trim())
        .includes(s.name);
    s.checked = Date.now();
  }
  async function restore(sid, current) {
    const grant = await devices.load(sid);
    if (!grant) {
      sessions.delete(sid);
      return null;
    }
    const s = current || { ...grant, sid, plays: new Map() };
    try {
      const user = await upstream(s, endpoint("/Users/" + id(s.uid)));
      applyPolicy(s, user);
    } catch (err) {
      if (![401, 403, 404].includes(err.statusCode)) throw err;
      await forget(sid);
      return null;
    }
    // Logout may have removed the grant while the validation request was in flight.
    if (!(await devices.load(sid))) return null;
    cache(s);
    return s;
  }

  // A shared grant belongs to the household, not to an individual car.
  const discard = (s) => !s.shared && upstream(s, endpoint("/Sessions/Logout"), { body: {} }).catch(() => {});
  function limit(req) {
    expire();
    const rate = attempts.get(req.ip) || { count: 0, until: Date.now() + 60000 };
    attempts.set(req.ip, rate);
    if (++rate.count > 8) throw failure(429, "尝试次数过多，请一分钟后重试");
  }
  function newSession(remember) {
    return {
      sid: remember ? randomBytes(32).toString("hex") : key(),
      device: key(),
      expires: Date.now() + (remember ? rememberSeconds : lifetime) * 1000,
      plays: new Map(),
    };
  }
  async function authenticate(req) {
    const { username, password } = req.body || {};
    if (typeof username !== "string" || !username.trim() || typeof password !== "string" || !password)
      throw failure(400, "请输入账号和密码");
    const s = newSession(req.body.remember === true);
    const data = await upstream(s, endpoint("/Users/AuthenticateByName"), {
      body: { Username: username.trim(), Pw: password },
    });
    if (!data?.AccessToken || !data.User?.Id) throw failure(401, "登录失败");
    s.token = data.AccessToken;
    s.uid = id(data.User.Id);
    try {
      applyPolicy(s, data.User);
      return s;
    } catch (err) {
      await discard(s);
      throw err;
    }
  }

  async function signIn(req, reply, s) {
    if (phones) s.account = await phones.account(s.phone);
    if (phones && !s.account) throw failure(403, "手机授权已取消");
    const remember = s.sid.length === 64;
    try {
      await forget(sessionId(req));
      if (remember) await devices.save(s);
    } catch (err) {
      await discard(s);
      throw failure(503, "无法保存登录，请取消勾选“记住这台设备”后重试");
    }
    if (s.cancelled) throw failure(410, "手机已取消这次登录");
    cache(s);
    const secure =
      req.protocol === "https" ||
      req.headers["x-forwarded-proto"] === "https" ||
      req.headers.origin?.startsWith("https://");
    reply.header(
      "Set-Cookie",
      "liauto_session=" +
        s.sid +
        "; Path=/; HttpOnly; SameSite=Strict" +
        (remember ? "; Max-Age=" + rememberSeconds : "") +
        (secure ? "; Secure" : ""),
    );
    return profile(s);
  }
  async function authorizeCar(req, checkActive) {
    limit(req);
    const phone = phones ? await phones.authorize(req.body) : undefined;
    const link = phones ? { grant: await phones.grant() } : await unlock(req.body.passphrase);
    checkActive();
    if (link.grant) {
      const { uid, token, device } = link.grant;
      const s = {
        ...newSession(!phones && req.body.remember === true),
        shared: true,
        phone,
        uid,
        token,
        device,
      };
      if (phones) {
        s.account = await phones.account(phone);
        if (!s.account) throw failure(403, "手机授权已取消");
      }
      try {
        const user = await upstream(s, endpoint("/Users/" + id(uid)));
        applyPolicy(s, user);
        return s;
      } catch (err) {
        // Only an invalid token warrants re-linking. Keep access restrictions and outages intact.
        if (err.statusCode !== 401) throw err;
        if (phones) throw failure(403, "片库授权已失效，请联系 NAS 管理员");
      }
    }
    if (!req.body.username) return null;
    const s = await authenticate(req);
    try {
      checkActive();
      await link.bind(s);
      s.shared = true;
      return s;
    } catch (err) {
      await discard(s);
      throw err;
    }
  }
  if (phones) phones.routes(app);
  async function disconnect(handle) {
    for (const [sid, s] of sessions) if (s.disconnect === handle) await forget(sid);
  }
  if (unlock || phones)
    installPairing(app, { authenticate: authorizeCar, signIn, discard, phones, disconnect });
  app.post("/api/login", { bodyLimit: 4096 }, async (req, reply) => {
    if (phones) throw failure(403, "仅支持已绑定手机扫码登录");
    limit(req);
    return signIn(req, reply, await authenticate(req));
  });
  app.post("/api/logout", async (req, reply) => {
    // Local sign-out works even after a restart or during an Emby outage.
    const sid = sessionId(req);
    const s = sessions.get(sid);
    reply.header("Set-Cookie", clearCookie);
    await forget(sid);
    if (s) await discard(s);
    return { ok: true };
  });

  app.get("/api/emby/items", async (req) => {
    const s = req.viewer;
    const { view, parent, search, start } = req.query;
    const offset = Math.max(0, Math.min(1000000, parseInt(start, 10) || 0));
    const records = await family.records(req);
    const progress = new Map(records?.map((record) => [record.id, record]));
    const params = { StartIndex: offset, Limit: 48, EnableUserData: !records, ImageTypeLimit: 1 };
    let path = "/Users/" + s.uid + "/Items";
    if (search)
      Object.assign(params, {
        SearchTerm: String(search).slice(0, 120),
        Recursive: true,
        IncludeItemTypes: "Movie,Series,Episode,Video",
      });
    else if (parent)
      Object.assign(params, { ParentId: id(parent), SortBy: "SortName", SortOrder: "Ascending" });
    else if (view === "libraries") path = "/Users/" + s.uid + "/Views";
    else if (view === "resume") {
      if (records) {
        const pending = records.filter((r) => !r.played && r.position > 0);
        const ids = pending.slice(offset, offset + 48).map((r) => r.id);
        if (!ids.length) return { items: [], total: pending.length };
        // Re-fetch visible items using the account's current library permissions.
        const result = await upstream(
          s,
          endpoint(path, { ...params, StartIndex: 0, Ids: ids.join(","), Recursive: true }),
        );
        const visible = new Map(result.Items.map((item) => [item.Id, card(item)]));
        return {
          items: ids
            .filter((id) => visible.has(id))
            .map((id) => ({ ...visible.get(id), ...progress.get(id) })),
          total: pending.length,
        };
      }
      path += "/Resume";
      params.MediaTypes = "Video";
    } else
      Object.assign(params, {
        Recursive: true,
        IncludeItemTypes: "Movie,Series,Video",
        SortBy: "DateCreated",
        SortOrder: "Descending",
      });
    const data = await upstream(s, endpoint(path, params));
    const items = data.Items.map((item) => {
      const info = card(item);
      if (!records) return info;
      return { ...info, position: 0, played: false, ...progress.get(info.id) };
    });
    return { items, total: data.TotalRecordCount ?? items.length };
  });

  async function relay(req, reply, url) {
    const controller = new AbortController();
    reply.raw.once("close", () => controller.abort());
    const deadline = setTimeout(() => controller.abort(), 45000);
    let res;
    try {
      res = await upstream(req.viewer, url, {
        stream: true,
        range: req.headers.range,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(deadline);
    }
    reply.code(res.status);
    for (const h of ["content-range", "content-length", "accept-ranges", "content-type"]) {
      if (res.headers.has(h)) reply.header(h, res.headers.get(h));
    }
    if (!res.body || req.method === "HEAD") {
      await res.body?.cancel();
      return reply.send();
    }
    return reply.send(Readable.fromWeb(res.body));
  }
  app.get("/api/emby/image/:id", async (req, reply) =>
    relay(
      req,
      reply,
      endpoint("/Items/" + id(req.params.id) + "/Images/Primary", {
        MaxWidth: 360,
        Quality: 85,
        Format: "jpg",
      }),
    ),
  );

  app.post("/api/emby/prepare/:id", async (req) => {
    const s = req.viewer;
    const item = await upstream(s, endpoint("/Users/" + s.uid + "/Items/" + id(req.params.id)));
    if (item.IsFolder || item.MediaType !== "Video" || item.PlayAccess === "None")
      throw failure(403, "当前条目无法播放");
    const detail = item.MediaSources?.length
      ? item
      : await upstream(s, endpoint("/Items/" + id(item.Id) + "/PlaybackInfo", { UserId: s.uid }));
    const source = detail.MediaSources?.[0];
    if (!source) throw failure(403, "当前条目无法播放");
    const tracks = source.MediaStreams?.length ? source.MediaStreams : item.MediaStreams || [];
    const video = tracks.find((t) => t.Type === "Video");
    const audio =
      tracks.find((t) => t.Type === "Audio" && t.IsDefault) || tracks.find((t) => t.Type === "Audio");
    const compatible =
      source.Container?.split(",").includes("mp4") &&
      video?.Codec === "h264" &&
      (!audio || ["aac", "mp3"].includes(audio.Codec)) &&
      (source.Bitrate || 0) < 8000000;
    const subtitles = tracks
      .filter((t) => t.Type === "Subtitle" && Number.isInteger(t.Index))
      .map((t) => {
        const label = t.DisplayTitle || t.Title || t.DisplayLanguage || t.Language || "字幕 " + t.Index;
        return {
          index: t.Index,
          label: label + (t.IsExternal ? " · 外挂" : ""),
          chinese: /中文|简体|繁体|汉语|國語|中字|chs|cht|chinese|zho|chi\b|zh\b/i.test(
            [t.Language, t.Title, t.DisplayTitle, t.DisplayLanguage].join(" "),
          ),
          preferred: t.IsDefault || source.DefaultSubtitleStreamIndex === t.Index,
        };
      });
    const preferred =
      subtitles.find((t) => t.chinese && /简|chs/i.test(t.label)) ||
      subtitles.find((t) => t.chinese) ||
      subtitles.find((t) => t.preferred);
    const choice = req.body?.subtitle ?? preferred?.index ?? -1;
    const subtitle = subtitles.find((t) => t.index === choice)?.index ?? -1;
    // Encode the chosen track into the video so PGS and styled ASS work on Canvas as well.
    const direct = subtitle < 0 && (req.body?.mode === "direct" || (req.body?.mode !== "hls" && compatible));
    const records = await family.records(req);
    const play = {
      member: req.member,
      key: key(),
      item: id(item.Id),
      source: id(source.Id || item.Id),
      subtitle,
      direct,
    };
    if (s.plays.size >= 4) s.plays.delete(s.plays.keys().next().value);
    s.plays.set(play.key, play);
    const ext = direct ? (source.Container || "mp4").split(",")[0] : "m3u8";
    return {
      playId: play.key,
      subtitles,
      subtitle,
      ext,
      mode: direct ? "direct" : "hls",
      position: records ? (records.find((r) => r.id === item.Id)?.position ?? 0) : card(item).position,
      libmediaUrl: "/api/emby/play/" + play.key + (direct ? "/file" : "/index.m3u8"),
    };
  });
  function current(req) {
    const play = req.viewer.plays.get(req.params.play);
    if (!play) throw failure(404, "请重新选择影片");
    return play;
  }
  function streamUrl(s, p) {
    const params = { MediaSourceId: p.source, PlaySessionId: p.key, DeviceId: s.device, UserId: s.uid };
    if (p.direct) return endpoint("/Videos/" + p.item + "/stream", { ...params, Static: true });
    return endpoint("/Videos/" + p.item + "/main.m3u8", {
      ...params,
      Container: "ts",
      SegmentContainer: "ts",
      SubtitleStreamIndex: p.subtitle,
      ...(p.subtitle >= 0 ? { SubtitleMethod: "Encode" } : {}),
      VideoCodec: "h264",
      AudioCodec: "aac",
      VideoBitRate: 3800000,
      AudioBitRate: 160000,
      MaxAudioChannels: 2,
      MaxWidth: 1920,
      MaxHeight: 1080,
      MaxVideoBitDepth: 8,
      SegmentLength: 4,
      EnableAutoStreamCopy: false,
    });
  }
  app.get("/api/emby/play/:play/file", async (req, reply) => {
    const p = current(req);
    if (!p.direct) throw failure(404, "请重新选择影片");
    return relay(req, reply, streamUrl(req.viewer, p));
  });
  app.get("/api/emby/play/:play/index.m3u8", async (req, reply) => {
    const p = current(req);
    if (p.direct) throw failure(404, "请重新选择影片");
    const url = streamUrl(req.viewer, p);
    const res = await upstream(req.viewer, url, { stream: true });
    return reply.type("application/vnd.apple.mpegurl").send(rewritePlaylist(await res.text(), url, p));
  });
  app.get("/api/emby/play/:play/segment/:file", async (req, reply) => {
    const index = req.params.file.match(/^(\d+)\.(?:ts|mp4|m4s|aac)$/i)?.[1];
    const url = current(req).segments?.[index];
    if (!url) throw failure(404, "找不到分片");
    return relay(req, reply, url);
  });
  app.post("/api/emby/play/:play/report", async (req) => {
    const p = current(req);
    if (req.member !== p.member) throw failure(403, "播放档案已变更");
    const { event, position, paused, ended } = req.body || {};
    const suffix = new Map([
      ["start", ""],
      ["progress", "/Progress"],
      ["stop", "/Stopped"],
    ]).get(event);
    if (suffix === undefined || !Number.isFinite(position) || position < 0) throw failure(400, "无效进度");
    if (p.member !== "main") {
      if (position > Number.MAX_SAFE_INTEGER) throw failure(400, "无效进度");
      await family.save(req, p.item, position, event === "stop" && ended === true);
      return { ok: true };
    }
    const body = {
      ItemId: p.item,
      MediaSourceId: p.source,
      PlaySessionId: p.key,
      SubtitleStreamIndex: p.subtitle,
      PositionTicks: Math.round(position * 10000),
      IsPaused: !!paused,
      CanSeek: true,
      PlayMethod: p.direct ? "DirectPlay" : "Transcode",
    };
    const res = await upstream(req.viewer, endpoint("/Sessions/Playing" + suffix), { body, stream: true });
    await res.body?.cancel();
    return { ok: true };
  });
  return phones;
}
