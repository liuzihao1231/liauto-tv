import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { text } from "node:stream/consumers";
import { historyRoot, listStore } from "./dramaHistory.js";

const derive = promisify(scrypt);
const context = Buffer.from("liauto-tv/household/v1");
const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const folder = () => join(historyRoot(), "sessions");
async function keyFor(password, salt) {
  return derive(password, salt, 32, { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 });
}
export function seal(key, salt, data) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(context);
  const bytes = Buffer.concat([iv, cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()]);
  return { salt, sealed: bytes.toString("base64") };
}

export function unseal(key, record) {
  const bytes = Buffer.from(record.sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(context);
  decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString());
}

// Provisioning is local only. The initial sealed value has no Emby grant.
export async function configureHousehold(password) {
  if (password.length < 12 || password.length > 256) throw new Error("家庭密码需为 12 至 256 位");
  const salt = randomBytes(24).toString("base64");
  const key = await keyFor(password, salt);
  await listStore(folder()).change("household", () => [seal(key, salt, null)]);
}

export function household(origin) {
  if (!existsSync(join(folder(), "household.json"))) return null;
  const store = listStore(folder());
  let active = 0;
  return async function unlock(password) {
    if (typeof password !== "string" || !password || password.length > 256)
      throw failure(400, "请输入家庭密码");
    if (active >= 2) throw failure(429, "正在验证，请稍后重试");
    active++;
    try {
      const [record] = await store.list("household");
      if (!record) throw failure(503, "未配置家庭密码");
      const key = await keyFor(password, record.salt);
      let grant;
      try {
        grant = unseal(key, record);
      } catch {
        throw failure(401, "家庭密码不正确");
      }
      if (grant && grant.origin !== origin) throw failure(409, "片库地址已变更，请管理员重置关联");
      return {
        grant,
        async bind({ uid, device, token }) {
          if (grant && grant.uid !== uid) throw failure(403, "请使用原来关联的 Emby 账号");
          await store.change("household", ([current]) => {
            if (current?.sealed !== record.sealed) throw failure(409, "关联已更新，请重新扫码");
            return [seal(key, record.salt, { origin, uid, device, token })];
          });
        },
      };
    } finally {
      active--;
    }
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.stdin.isTTY) throw new Error("请通过标准输入传入家庭密码");
  await configureHousehold((await text(process.stdin)).replace(/\r?\n$/, ""));
}
