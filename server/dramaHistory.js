import fs from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// Keep viewing history outside the static media and transcoding cache directories.
export function dramaHistory(
  root = process.env.DRAMA_HISTORY_DIR || join(homedir(), ".liauto-tv", "history"),
) {
  const writes = new Map();
  const file = (uid) => join(root, uid + ".json"); // validated Emby user ID
  async function read(uid) {
    try {
      return JSON.parse(await fs.readFile(file(uid), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }
  async function update(uid, series, entry) {
    const items = (await read(uid)).filter((item) => item.series !== series);
    if (entry) items.unshift(entry);
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const temp = join(root, randomUUID() + ".tmp");
    try {
      await fs.writeFile(temp, JSON.stringify(items.slice(0, 24)), { mode: 0o600 });
      await fs.rename(temp, file(uid));
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  return {
    async list(uid) {
      await writes.get(uid);
      return read(uid);
    },
    async save(uid, series, entry) {
      // A tab may finish one episode while another tab is saving a different show.
      const prior = writes.get(uid) || Promise.resolve();
      const next = prior.catch(() => {}).then(() => update(uid, series, entry));
      writes.set(uid, next);
      try {
        await next;
      } finally {
        if (writes.get(uid) === next) writes.delete(uid);
      }
    },
  };
}
