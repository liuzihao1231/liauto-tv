// Use the exact libmedia v1.3.0 runtime paired with the locked npm package.
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const esm = join(root, "node_modules/@libmedia/avplayer/dist/esm");
const assets = join(root, "public/assets");
const revision = "18a7333e3e0da8e47945b85a08cb10e58b9f8b0a";
const base = "https://raw.githubusercontent.com/zhaohappy/libmedia/" + revision + "/dist/";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

await mkdir(assets, { recursive: true });
const chunks = (await readdir(esm)).filter(name => /^\d+\.avplayer\.js$/.test(name));
if (!chunks.length) throw new Error("Missing libmedia worker chunks");
for (const name of chunks) await copyFile(join(esm, name), join(assets, name));

async function prepare(line) {
  const [expected, name] = line.split(/\s+/);
  const target = join(root, "public/libmedia", name);
  const local = await readFile(target).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (local && digest(local) === expected) return;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(base + name, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(name + " returned HTTP " + res.status);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (digest(bytes) !== expected) throw new Error("Checksum mismatch for " + name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, attempt * 1000));
    }
  }
}

const manifest = await readFile(new URL("./libmedia.sha256", import.meta.url), "utf8");
const files = manifest.trim().split(/\r?\n/);
for (let i = 0; i < files.length; i += 3) await Promise.all(files.slice(i, i + 3).map(prepare));
console.log("libmedia ready:", chunks.length, "worker chunks and", files.length, "verified WASM files");
