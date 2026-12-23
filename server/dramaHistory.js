import fs from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

// Keep viewing history outside the static media and transcoding cache directories.
export function historyRoot() {
  return process.env.DRAMA_HISTORY_DIR || join(homedir(), ".liauto-tv", "history");
}

// Keys are built on the server from validated account and member IDs.
export function listStore(root) {
  const writes = new Map();
  const file = (uid) => join(root, uid + ".json");
  async function read(uid) {
    try {
      return JSON.parse(await fs.readFile(file(uid), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }
  async function update(uid, modify) {
    const items = modify(await read(uid));
    const dir = dirname(file(uid));
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, randomUUID() + ".tmp");
    try {
      await fs.writeFile(temp, JSON.stringify(items), { mode: 0o600 });
      await fs.rename(temp, file(uid));
      return items;
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  return {
    async list(uid) {
      await writes.get(uid);
      return read(uid);
    },
    async change(uid, modify) {
      // A tab may finish one episode while another tab is saving a different show.
      const prior = writes.get(uid) || Promise.resolve();
      const next = prior.catch(() => {}).then(() => update(uid, modify));
      writes.set(uid, next);
      try {
        return await next;
      } finally {
        if (writes.get(uid) === next) writes.delete(uid);
      }
    },
  };
}

export function dramaHistory(root = historyRoot()) {
  const store = listStore(root);
  return {
    list: store.list,
    save: (uid, series, entry) =>
      store.change(uid, (items) => {
        const other = items.filter((item) => item.series !== series);
        if (entry) other.unshift(entry);
        return other.slice(0, 24);
      }),
  };
}
