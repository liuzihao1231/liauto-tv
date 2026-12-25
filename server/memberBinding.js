import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { join } from "node:path";
import { historyRoot, listStore } from "./dramaHistory.js";

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const ticket = () => randomBytes(24).toString("base64url");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const expired = () => fail(410, "绑定码已过期，请重新获取");
export function memberKey(req, origin) {
  if (!req.viewer?.account || req.viewer.account.id !== req.member) throw fail(403, "请先登录家庭账户");
  return hash(JSON.stringify([origin, req.viewer.uid, req.member]));
}

// Register only with a server-supplied provider. No route accepts browser
// cookies, provider endpoints or a member ID as authorization.
export function installMemberBinding(app, { service, label, key, origin, client, directory = service }) {
  const prefix = "/api/" + service + "/";
  const store = listStore(join(historyRoot(), directory));
  const keyBytes = hkdfSync("sha256", key, Buffer.from(origin), `liauto-tv/${service}/v1`, 32);
  const pending = new Map();
  const member = (req) => memberKey(req, origin);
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
      throw fail(409, `无法恢复${label}登录，请解绑后重新授权`);
    }
  }
  const post = (path, handler) => app.post(prefix + path, { bodyLimit: 2048 }, handler);
  app.get(prefix + "account", async (req) => {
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
    if (await load(owner)) throw fail(409, `请先解绑原来的${label}账号`);
    if (!req.viewer.sid) throw expired();
    const entry = { sid: req.viewer.sid, id: ticket(), end: Date.now() + 170000 };
    pending.set(owner, entry);
    const qr = await client.qr();
    if (pending.get(owner) !== entry || entry.end <= Date.now()) throw expired();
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
      if (typeof name !== "string" || !name.trim() || !jar || typeof jar !== "object")
        throw fail(502, "未收到有效的账号授权");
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
  return { store, member, load, post };
}
