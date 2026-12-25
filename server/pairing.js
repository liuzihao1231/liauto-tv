import { randomBytes, randomInt } from "node:crypto";

const ttl = 180000;
const secret = () => randomBytes(24).toString("base64url");
const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode });

// The QR only identifies a request. A separate, car-only secret is needed to
// receive a session. Neither value is included in a server URL or access log.
export function installPairing(app, { authenticate, signIn, discard, phones, disconnect, now = Date.now }) {
  const pending = new Map();
  const starts = new Map();
  const claiming = new Map();
  function remove(code, entry) {
    if (!pending.delete(code)) return;
    if (entry.grant) void discard(entry.grant);
  }
  function expire() {
    const time = now();
    for (const [code, entry] of pending) if (entry.expires <= time) remove(code, entry);
    for (const [ip, bucket] of starts) if (bucket.until <= time) starts.delete(ip);
  }
  const timer = setInterval(expire, 10000);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    for (const [code, entry] of pending) remove(code, entry);
  });
  const expired = () => failure(410, "二维码已失效，请在车机上刷新后重新扫码");
  function lookup(body, car = false) {
    const code = body?.code;
    const entry = pending.get(code);
    if (!entry || (car && body.proof !== entry.proof)) throw expired();
    if (entry.expires <= now()) {
      remove(code, entry);
      throw expired();
    }
    return entry;
  }
  const route = (path, handler) => app.post("/api/pair/" + path, { bodyLimit: 4096 }, handler);
  route("start", async (req) => {
    expire();
    const bucket = starts.get(req.ip) || { count: 0, until: now() + 60000 };
    if (++bucket.count > 30 || pending.size >= 256) throw failure(429, "请求过多，请稍后刷新二维码");
    starts.set(req.ip, bucket);
    const code = secret();
    const entry = {
      proof: secret(),
      digits: String(randomInt(1000, 10000)),
      expires: now() + ttl,
      status: "waiting",
    };
    pending.set(code, entry);
    return { ...(phones ? { site: phones.site } : {}), code, proof: entry.proof, digits: entry.digits, ttl };
  });
  route("scan", async (req) => {
    const entry = lookup(req.body);
    if (entry.status === "waiting") entry.status = "scanned";
    if (entry.status !== "scanned") throw expired();
    return { ...(phones ? { phoneOnly: true } : {}), digits: entry.digits, ttl: entry.expires - now() };
  });
  route("login", async (req) => {
    const entry = lookup(req.body);
    if (entry.status !== "scanned") throw expired();
    entry.tries = (entry.tries || 0) + 1;
    if (entry.tries > 5) {
      remove(req.body.code, entry);
      throw expired();
    }
    const checkActive = () => {
      if (lookup(req.body) !== entry) throw expired();
    };
    entry.status = "verifying";
    let grant;
    try {
      grant = await authenticate(req, checkActive);
      if (!grant) {
        checkActive();
        entry.status = "scanned";
        return { setup: true };
      }
    } catch (err) {
      entry.status = "scanned";
      throw err;
    }
    if (pending.get(req.body.code) !== entry || entry.expires <= now()) {
      void discard(grant);
      throw expired();
    }
    let extra;
    try {
      if (phones) {
        extra = await phones.used(grant.phone);
        // This handle can only end this scan, never claim or resume its session.
        grant.disconnect = secret();
        extra.disconnect = grant.disconnect;
        extra.account = grant.account.name;
      }
      checkActive();
    } catch (err) {
      entry.status = "scanned";
      throw err;
    }
    entry.grant = grant;
    entry.status = "ready";
    return { ok: true, ...extra };
  });
  route("poll", async (req, reply) => {
    const entry = lookup(req.body, true);
    if (entry.status !== "ready") return { status: entry.status };
    // Consume synchronously before persisting the grant or issuing any cookie.
    pending.delete(req.body.code);
    const grant = entry.grant;
    if (grant.disconnect) claiming.set(grant.disconnect, grant);
    try {
      await signIn(req, reply, grant);
      return { status: "done" };
    } finally {
      claiming.delete(grant.disconnect);
    }
  });
  if (phones)
    route("disconnect", async (req) => {
      const handle = req.body?.disconnect;
      if (typeof handle !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(handle)) throw expired();
      for (const [code, entry] of pending) {
        if (entry.grant?.disconnect === handle) remove(code, entry);
      }
      const grant = claiming.get(handle);
      if (grant) grant.cancelled = true;
      await disconnect(handle);
      return { ok: true };
    });
  route("cancel", async (req) => {
    const entry = lookup(req.body, true);
    remove(req.body.code, entry);
    return { ok: true };
  });
}
