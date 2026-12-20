import { test } from "node:test";
import assert from "node:assert/strict";
import { episodeBuffer, neighbor } from "../src/episodes.js";

const episodes = ["1", "2", "3", "4"].map((id) => ({ id, series: "10", drama: true, locked: id === "3" }));
const first = { ...episodes[0], episodes, episodeIndex: 0 };
const second = neighbor(first, 1);

test("advance only to the immediate playable neighbor", () => {
  assert.equal(second.id, "2");
  assert.equal(neighbor(second, -1).id, "1");
  assert.equal(neighbor(first, -1), null);
  assert.equal(neighbor(second, 1), null);
  assert.equal(neighbor({ ...first, episodeIndex: 3 }, 1), null);
  assert.equal(neighbor({ drama: false }, 1), null);
});

test("ready and in-flight episodes both reuse a single preparation", async () => {
  for (const completed of [false, true]) {
    const statuses = [];
    const job = Promise.withResolvers();
    let calls = 0;
    const buffer = episodeBuffer(() => {
      calls++;
      return job.promise;
    });
    buffer.prefetch(second, (msg) => statuses.push(msg));
    if (completed) {
      job.resolve("file");
      await job.promise;
    }
    const loading = buffer.take(second);
    job.resolve("file");
    assert.equal(await loading, "file");
    assert.equal(calls, 1);
    assert.equal(statuses.length, completed ? 2 : 1);
  }
});

test("failed prefetch retries once when needed, leaving the current episode alone", async () => {
  let calls = 0;
  const buffer = episodeBuffer(async () => {
    if (++calls === 1) throw new Error("busy");
    return "file";
  });
  buffer.prefetch(second, () => {});
  assert.equal(await buffer.take(second), "file");
  assert.equal(calls, 2);
});

test("leaving a series ignores stale progress and prevents reusing another series' file", async () => {
  const job = Promise.withResolvers();
  const statuses = [];
  const buffer = episodeBuffer((episode) =>
    episode.series === "10" ? job.promise : Promise.resolve("other"),
  );
  buffer.prefetch(second, (msg) => statuses.push(msg));
  buffer.clear();
  job.resolve("file");
  await job.promise;
  assert.equal(statuses.length, 1);
  assert.equal(await buffer.take({ ...second, series: "11" }), "other");
});
