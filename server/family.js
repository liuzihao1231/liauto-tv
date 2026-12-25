import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { historyRoot, listStore } from "./dramaHistory.js";

const main = { id: "main", name: "主档案", avatar: 0 };
const members = (items) => (items.length ? items : [main]);
const invalid = (message) => Object.assign(new Error(message), { statusCode: 400 });

export function installFamily(app) {
  const root = historyRoot();
  const profiles = listStore(join(root, "profiles"));
  const emby = listStore(join(root, "emby"));
  const list = async (uid) => members(await profiles.list(uid));
  app.decorateRequest("historyKey", null);
  app.decorateRequest("member", "main");
  app.addHook("onRequest", async (req, reply) => {
    if (!req.viewer) return;
    const route = req.routeOptions.url || "";
    const uid = req.viewer.uid;
    req.historyKey = uid;
    // Membership is per request. Two tabs sharing a cookie can play as different people.
    if (
      !route.startsWith("/api/emby/") &&
      !route.startsWith("/api/drama/") &&
      !route.startsWith("/api/bili/") &&
      !route.startsWith("/api/tencent/") &&
      !route.startsWith("/api/iqiyi/")
    )
      return;
    const requested = req.headers["x-liauto-member"];
    const locked = req.viewer.account?.id;
    if (locked && requested && requested !== locked)
      return reply.code(403).send({ error: "请重新扫码切换账户" });
    const member = locked ?? requested ?? "main";
    if (member === "main") return;
    if (!(await list(uid)).some((entry) => entry.id === member))
      return reply.code(403).send({ error: "请重新选择家庭成员" });
    req.member = member;
    req.historyKey = join("members", uid, member);
  });

  app.get("/api/profiles", async (req) => ({
    items: req.viewer.account ? [req.viewer.account] : await list(req.viewer.uid),
  }));
  // Only serve portraits provisioned for this account, never a client-provided file path.
  app.get("/api/profiles/:id/avatar", async (req, reply) => {
    const uid = req.viewer.uid;
    if (req.viewer.account && req.viewer.account.id !== req.params.id)
      return reply.code(404).send({ error: "找不到头像" });
    const person = (await list(uid)).find((p) => p.id === req.params.id);
    if (!person || !["jpg", "png"].includes(person.photo) || !/^[a-zA-Z0-9_-]+$/.test(person.id))
      return reply.code(404).send({ error: "找不到头像" });
    const data = await readFile(join(root, "avatars", uid, person.id + "." + person.photo)).catch(() => null);
    if (!data) return reply.code(404).send({ error: "找不到头像" });
    return reply.type(person.photo === "png" ? "image/png" : "image/jpeg").send(data);
  });
  app.post("/api/profiles", { bodyLimit: 1024 }, async (req, reply) => {
    if (req.viewer.account) return reply.code(403).send({ error: "请在家庭后台管理账户" });
    const { id, avatar, name } = req.body || {};
    if (typeof name !== "string" || !name.trim() || name.trim().length > 12 || /[\x00-\x1f]/.test(name))
      throw invalid("请输入 1 到 12 个字符的昵称");
    if (!Number.isInteger(avatar) || avatar < 0 || avatar >= 8) throw invalid("请选择头像");
    const entry = { id: id ?? randomUUID(), name: name.trim(), avatar };
    const items = await profiles.change(req.viewer.uid, (saved) => {
      const all = members(saved);
      const existing = all.find((item) => item.id === id);
      if (id != null && !existing) throw invalid("找不到该成员");
      if (existing?.photo) {
        entry.photo = existing.photo;
        entry.usePhoto = req.body.usePhoto !== false;
      }
      if (id == null && all.length >= 8) throw invalid("最多添加 8 位成员");
      if (all.some((item) => item.id !== id && item.name === entry.name)) throw invalid("该昵称已使用");
      return id == null ? [...all, entry] : all.map((item) => (item.id === id ? entry : item));
    });
    return { items, member: entry };
  });
  return {
    async records(req) {
      return req.member === "main" ? null : await emby.list(req.historyKey);
    },
    async save(req, id, position, ended) {
      await emby.change(req.historyKey, (items) => {
        const others = items.filter((item) => item.id !== id);
        const record = { id, position: ended ? 0 : Math.round(position), played: ended };
        return [record, ...others].slice(0, 1000);
      });
    },
  };
}
