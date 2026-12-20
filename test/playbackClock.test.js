import { test } from "node:test";
import assert from "node:assert/strict";
import { playbackClock } from "../src/playbackClock.js";

function fixture() {
  const corrections = [];
  let stats;
  let rate = 1;
  const sample = playbackClock({
    get currentTime() {
      return stats.audioCurrentTime;
    },
    getStats: () => stats,
    getPlaybackRate: () => rate,
    onMasterTimerUpdate: (pts) => corrections.push(pts),
  });
  return {
    corrections,
    tick(now, audio, video, speed = 1, active = true) {
      rate = speed;
      stats = { audioCurrentTime: BigInt(audio), videoCurrentTime: BigInt(video) };
      return sample(now, active);
    },
  };
}

test("asynchronous audio and video worker reports stay aligned at all supported rates", () => {
  for (const speed of [1, 1.5, 2]) {
    const { tick, corrections } = fixture();
    for (let t = 1000; t < 6000; t += 500) {
      tick(t, t * speed, (t - 100) * speed, speed);
      tick(t + 400, t * speed, (t + 400) * speed, speed);
    }
    assert.deepEqual(corrections, []);
  }
});

test("only sustained drift resets the master clock, always using audio and with a cooldown", () => {
  for (const offset of [-800, 800]) {
    const { tick, corrections } = fixture();
    for (let t = 1000; t <= 2000; t += 500) tick(t, t, t + offset);
    assert.deepEqual(corrections, []);
    for (let t = 2500; t <= 7000; t += 500) tick(t, t, t + offset);
    assert.deepEqual(corrections, [2500n]);
  }
});

test("stalls show buffering without clock corrections, pauses and seeks reset observation", () => {
  const { tick, corrections } = fixture();
  assert.equal(tick(0, 1000, 1100), false);
  assert.equal(tick(1700, 1000, 1100), true);
  assert.equal(tick(1900, 1200, 1700), false);
  tick(2400, 1700, 2200);
  assert.equal(tick(4000, 1700, 2200, 1, false), false);
  assert.equal(tick(9000, 20000, 20500), false);
  tick(9500, 20500, 21000);
  tick(10000, 21000, 21000);
  assert.deepEqual(corrections, []);
});
