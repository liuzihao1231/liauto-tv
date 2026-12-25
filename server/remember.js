import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { historyRoot, listStore } from "./dramaHistory.js";

export const rememberSeconds = 90 * 86400;

// The random HttpOnly cookie stays in the browser. The private volume contains
// only a lookup digest and a sealed Emby grant. Neither contains a password.
export function rememberedDevices(origin) {
  const store = listStore(join(historyRoot(), "sessions"));
  const digest = (sid) => createHash("sha256").update(sid).digest("hex");
  const context = Buffer.from("liauto-tv/device/v1/" + origin);
  const active = (records, hash) => records.filter((r) => r.expires > Date.now() && r.hash !== hash);
  return {
    async save({ sid, uid, device, token, expires, shared, phone }) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", Buffer.from(sid, "hex"), iv);
      cipher.setAAD(context);
      const body = Buffer.from(JSON.stringify({ uid, device, token, expires, shared, phone }));
      const sealed = Buffer.concat([iv, cipher.update(body), cipher.final(), cipher.getAuthTag()]).toString(
        "base64",
      );
      const hash = digest(sid);
      await store.change("devices", (records) =>
        [{ hash, sealed, expires }, ...active(records, hash)].slice(0, 128),
      );
    },
    async load(sid) {
      const hash = digest(sid);
      const record = (await store.list("devices")).find((r) => r.hash === hash);
      if (!record || record.expires <= Date.now()) return null;
      try {
        const bytes = Buffer.from(record.sealed, "base64");
        const decipher = createDecipheriv("aes-256-gcm", Buffer.from(sid, "hex"), bytes.subarray(0, 12));
        decipher.setAAD(context);
        decipher.setAuthTag(bytes.subarray(-16));
        const grant = JSON.parse(
          Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString(),
        );
        return grant.expires === record.expires ? grant : null;
      } catch {
        return null;
      }
    },
    async forget(sid) {
      if (sid?.length === 64) await store.change("devices", (records) => active(records, digest(sid)));
    },
    async prune() {
      if ((await store.list("devices")).some((r) => r.expires <= Date.now()))
        await store.change("devices", (records) => active(records));
    },
  };
}
