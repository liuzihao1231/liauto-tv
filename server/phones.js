import { createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { text } from "node:stream/consumers";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { historyRoot, listStore } from "./dramaHistory.js";
import { household, seal, unseal } from "./household.js";

const random = () => randomBytes(24).toString("base64url");
const error = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const invalid = () => error(410, "绑定邀请已过期或已使用，请重新申请");
const unauthorized = () => error(403, "这台手机尚未授权，请先扫描管理员生成的绑定码");
const vault = () => listStore(join(historyRoot(), "sessions"));
const cleanName = (value) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 12 || /[\x00-\x1f]/.test(value))
    throw error(400, "请填写 1 到 12 个字符的名称");
  return value.trim();
};

// Run once inside the NAS. The wrapping key lives outside the history volume.
export async function provision(origin, password, file) {
  const unlock = household(origin);
  if (!unlock) throw Error("请先关联家庭片库");
  const { grant } = await unlock(password);
  if (!grant) throw Error("尚未关联 Emby");
  const key = randomBytes(32);
  const admin = random();
  await writeFile(file, JSON.stringify({ key: key.toString("base64"), admin }), { flag: "wx", mode: 0o600 });
  await vault().change("phone-grant", () => [seal(key, random(), grant)]);
}

function valid(pub, signature, message) {
  try {
    if (
      typeof pub !== "string" ||
      !/^([A-Za-z0-9+/]{4}){30}([A-Za-z0-9+/]{2}==)$/.test(pub) ||
      typeof signature !== "string" ||
      signature.length !== 88
    )
      return false;
    const key = createPublicKey({ key: Buffer.from(pub, "base64"), format: "der", type: "spki" });
    return (
      key.asymmetricKeyType === "ec" &&
      key.asymmetricKeyDetails.namedCurve === "prime256v1" &&
      verify(
        "sha256",
        Buffer.from(message),
        { key, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64"),
      )
    );
  } catch {
    return false;
  }
}

export function phoneRegistry(origin, file, site) {
  const config = JSON.parse(readFileSync(file, "utf8"));
  const key = Buffer.from(config.key, "base64");
  const admin = Buffer.from(config.admin);
  if (
    admin.length !== 32 ||
    key.length !== 32 ||
    (!/^https:\/\//.test(site) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(site))
  )
    throw Error("请检查密钥和播放器 HTTPS 地址");
  const store = vault();
  const profiles = listStore(join(historyRoot(), "profiles"));
  const fallback = (items) => (items.length ? items : [{ id: "main", name: "主档案", avatar: 0 }]);
  async function accounts() {
    return fallback(await profiles.list((await grant()).uid));
  }
  async function create(name) {
    const { uid } = await grant();
    const entry = { id: randomUUID(), name: cleanName(name) };
    await profiles.change(uid, (saved) => {
      const all = fallback(saved);
      if (all.some((p) => p.name === entry.name)) throw error(409, "该账户已存在，请从账户列表生成绑定码");
      if (all.length >= 8) throw error(400, "家庭账户最多 8 位");
      return [...all, { ...entry, avatar: all.length % 8 }];
    });
    return entry;
  }
  const invites = new Map();
  const sponsors = new Map();
  const phones = () => store.list("phones");
  const has = async (id) => !!id && (await phones()).some((p) => p.id === id);
  function prune() {
    for (const map of [invites, sponsors])
      for (const [token, value] of map) if (value.expires <= Date.now()) map.delete(token);
  }
  async function invite(name, member, by = null) {
    prune();
    if (invites.size >= 32) throw error(429, "待绑定邀请过多，请稍后重试");
    // An existing profile can only be selected through the LAN administrator.
    const account = by
      ? { name: cleanName(name) }
      : member
        ? (await accounts()).find((p) => p.id === member)
        : await create(name);
    if (!account) throw error(404, "账户不存在");
    if (by && (await accounts()).some((p) => p.name === account.name))
      throw error(409, "邀请新成员请使用新名称，已有账户请由管理员绑定");
    const token = random(),
      expires = Date.now() + 180000;
    invites.set(token, { name: account.name, member: account.id, by, expires });
    return { url: new URL(site).origin + "/#bind=" + token, expires, name: account.name };
  }
  function check(token) {
    prune();
    const record = invites.get(token);
    if (!record) throw invalid();
    return record;
  }
  async function grant() {
    const [record] = await store.list("phone-grant");
    const info = unseal(key, record);
    if (info.origin !== origin || !info.uid || !info.token) throw error(503, "片库授权不匹配");
    return info;
  }
  return {
    site: new URL(site).origin,
    has,
    async account(id) {
      if (!id) return null;
      const phone = (await phones()).find((p) => p.id === id);
      if (!phone) return null;
      return (await accounts()).find((p) => p.id === phone.member);
    },
    grant,
    invite,
    checkAdmin(value) {
      const bytes = Buffer.from(value || "");
      return bytes.length === admin.length && timingSafeEqual(admin, bytes);
    },
    async list() {
      prune();
      const profiles = await accounts();
      return {
        members: profiles.map(({ id, name }) => ({ id, name })),
        phones: (await phones()).map(({ id, member, created, last }) => ({
          id,
          member,
          name: profiles.find((p) => p.id === member)?.name,
          created,
          last,
        })),
        pending: [...invites].map(([token, { name, expires }]) => ({ token, name, expires })),
      };
    },
    cancel(token) {
      invites.delete(token);
      return { ok: true };
    },
    async edit(id, name) {
      if (name === null) {
        await store.change("phones", (items) => items.filter((p) => p.id !== id));
        for (const [token, r] of invites) if (r.by === id) invites.delete(token);
      } else {
        const { uid } = await grant();
        const label = cleanName(name);
        await profiles.change(uid, (saved) => {
          const all = fallback(saved);
          if (!all.some((p) => p.id === id)) throw error(404, "账户不存在");
          if (all.some((p) => p.id !== id && p.name === label)) throw error(409, "名称已使用");
          return all.map((p) => (p.id === id ? { ...p, name: label } : p));
        });
        for (const [token, r] of invites) if (r.member === id) invites.delete(token);
      }
      return { ok: true };
    },
    async authorize({ pub, signature, code, remember }) {
      const phone = (await phones()).find((p) => p.pub === pub);
      if (!phone || !valid(pub, signature, "liauto:login:" + code + ":" + (remember === true ? 1 : 0)))
        throw unauthorized();
      return phone.id;
    },
    async used(id) {
      await store.change("phones", (items) => {
        if (!items.some((p) => p.id === id)) throw unauthorized();
        return items.map((p) => (p.id === id ? { ...p, last: Date.now() } : p));
      });
      prune();
      const sponsor = random();
      sponsors.set(sponsor, { id, expires: Date.now() + 180000 });
      return { sponsor };
    },
    routes(app) {
      const route = (path, fn) =>
        app.post("/api/pair/" + path, { bodyLimit: 2048 }, async (req) => fn(req.body || {}));
      route("invitation", ({ token }) => {
        const { expires, name } = check(token);
        return { expires, name };
      });
      route("bind", async ({ token, pub, signature }) => {
        const { by, name, member } = check(token);
        if (typeof token !== "string" || !valid(pub, signature, "liauto:bind:" + token))
          throw error(403, "手机密钥验证失败");
        invites.delete(token);
        if ((await phones()).some((p) => p.pub === pub))
          throw error(409, "此手机已绑定，请先在后台撤销原绑定");
        if (by && !(await has(by))) throw invalid();
        const account = by ? await create(name) : (await accounts()).find((p) => p.id === member);
        if (!account) throw invalid();
        await store.change("phones", (items) => {
          if (by && !items.some((p) => p.id === by)) throw invalid();
          if (items.some((p) => p.pub === pub)) throw error(409, "此手机已绑定，可直接扫描车机二维码");
          if (items.length >= 32) throw error(409, "最多可绑定 32 台设备");
          return [{ id: random(), pub, member: account.id, created: Date.now(), last: null }, ...items];
        });
        return { ok: true };
      });
      route("invite", async ({ sponsor, name }) => {
        prune();
        const session = sponsors.get(sponsor);
        if (!session) throw error(410, "请重新扫码登录后再邀请");
        const label = cleanName(name);
        sponsors.delete(sponsor);
        if (!(await has(session.id))) throw unauthorized();
        return invite(label, null, session.id);
      });
    },
  };
}

// A second listener, never mounted under the public player or its reverse proxy.
export async function management(registry, address, dist) {
  if (!/^(?:192\.168|10\.\d+|172\.(?:1[6-9]|2\d|3[01])|127\.0)\.\d+\.\d+:\d+$/.test(address))
    throw Error("仅支持局域网管理地址");
  const app = Fastify({ bodyLimit: 2048 });
  const prefix = address.slice(0, address.lastIndexOf(".") + 1);
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer")
      .header("X-Frame-Options", "DENY")
      .header(
        "Content-Security-Policy",
        "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'",
      );
    if (
      req.headers.host !== address ||
      !req.ip.startsWith(prefix) ||
      req.headers.forwarded ||
      req.headers["x-forwarded-for"] ||
      req.headers["x-forwarded-host"]
    )
      return reply.code(403).send({ error: "请在家庭局域网直接访问" });
    if (
      req.method === "POST" &&
      (req.headers.origin !== "http://" + address ||
        !req.headers["content-type"]?.startsWith("application/json") ||
        !registry.checkAdmin(req.headers["x-admin-key"]))
    )
      return reply.code(403).send({ error: "请使用管理员快捷方式打开" });
  });
  app.get("/", async (_, reply) =>
    reply
      .type("text/html; charset=utf-8")
      .send(
        (await readFile(join(dist, "index.html"), "utf8")).replace("<html ", "<html data-manager='true' "),
      ),
  );
  await app.register(fastifyStatic, { root: join(dist, "assets"), prefix: "/assets/" });
  app.post("/manage/list", async () => registry.list());
  app.post("/manage/invite", async (req) => registry.invite(req.body?.name, req.body?.member));
  app.post("/manage/cancel", async (req) => registry.cancel(req.body?.token));
  app.post("/manage/rename", async (req) => registry.edit(req.body?.id, req.body?.name ?? ""));
  app.post("/manage/revoke", async (req) => registry.edit(req.body?.id, null));
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.stdin.isTTY) throw Error("请通过标准输入传入原家庭密码");
  const origin = process.env.EMBY_URL.replace(/\/+$/, "").replace(/\/emby$/i, "") + "/emby";
  await provision(origin, (await text(process.stdin)).replace(/\r?\n$/, ""), process.argv[2]);
}
