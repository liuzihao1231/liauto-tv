import test from "node:test";
import assert from "node:assert/strict";
import { stallMonitor, nextRecovery } from "../src/recovery.js";

test("a frozen render counter recovers after four seconds of advancing audio", () => {
  const sample = stallMonitor();
  for (let t = 0; t <= 4000; t += 100)
    assert.equal(sample(t, true, { videoFrameRenderCount: 12n }, t, false), t === 4000);
  for (let t = 4100; t < 12100; t += 100)
    assert.equal(sample(t, true, { videoFrameRenderCount: BigInt(t) }, t, false), false);
});
test("pause, a hidden tab, timer suspension and a normal PCM refill never count as a stall", () => {
  const sample = stallMonitor();
  for (let t = 0; t <= 10000; t += 100)
    assert.equal(sample(t, t < 3000 || t > 8000, { videoCurrentTime: 1 }, t, false), false);
  for (let t = 20000; t <= 35000; t += 100)
    assert.equal(sample(t, true, { videoCurrentTime: 1 }, 33, true), t === 35000);
});
test("DASH retries once mid-play, falls back on startup or a repeat fault, and stops after three attempts", () => {
  assert.deepEqual(nextRecovery(0, "mpd", true), { attempt: 1, mp4Only: false });
  assert.equal(nextRecovery(0, "mpd", false).mp4Only, true);
  assert.equal(nextRecovery(1, "mpd", true).mp4Only, true);
  assert.equal(nextRecovery(2, "mp4", true).mp4Only, true);
  assert.equal(nextRecovery(3, "mp4", true), null);
});
