import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../src/pcm.worklet.js", import.meta.url), "utf8");

function fixture() {
  let Processor;
  const messages = [];
  const requests = [];
  const env = {
    sampleRate: 48000, currentTime: 0, currentFrame: 0, ArrayBuffer,
    AudioWorkletProcessor: class {
      port = { postMessage: m => messages.push(m) };
    },
    registerProcessor: (_, implementation) => { Processor = implementation; },
  };
  vm.runInNewContext(source, env);
  const worklet = new Processor();
  const port = { postMessage: m => requests.push(m.data), close() {} };
  const command = (type, args = {}) => worklet.command({ type, ...args });
  command("start", { rate: 1, position: 0, epoch: 1, port });
  const feed = (count, sample = 1) => {
    for (let i = 0; i < count; i++) {
      assert.equal(requests.length, 1);
      const { seq, params } = requests.shift();
      const result = sample === null ? -1048576 : new Float32Array(2 * params.nbSamples).fill(sample).buffer;
      worklet.receive({ type: "reply", data: { seq, result } });
    }
  };
  const play = (quanta) => {
    let out;
    for (let i = 0; i < quanta; i++) {
      out = [new Float32Array(128), new Float32Array(128)];
      worklet.process([], [out]);
      env.currentFrame += 128;
      env.currentTime = env.currentFrame / env.sampleRate;
    }
    return out[0][0];
  };
  return { worklet, command, feed, play, messages, requests };
}

test("underruns freeze time, refill before restarting and never count silence as media", () => {
  const { worklet, feed, play, messages } = fixture();
  feed(47);
  assert.equal(play(47 * 32), 1);
  const position = worklet.position;
  assert.ok(Math.abs(position - 47 * 4096 / 48) < 0.01);
  assert.equal(play(800), 0);
  assert.equal(worklet.position, position);
  assert.equal(messages.at(-1).waiting, true);
  feed(29);
  assert.equal(play(64), 0);
  assert.equal(worklet.position, position);
  feed(1);
  assert.equal(play(1), 1);
  assert.equal(messages.at(-1).waiting, false);
  assert.ok(worklet.position - position < 3);
});

test("seek drains in-flight PCM and never plays data from a previous position", () => {
  const { worklet, command, feed, play, messages } = fixture();
  feed(18);
  play(12);
  command("flush");
  assert.equal(play(3), 0);
  feed(1);
  assert.equal(messages.at(-1).type, "drained");
  command("seek", { rate: 1.5, position: 12000, epoch: 2 });
  feed(18, 0.25);
  assert.equal(play(1), 0.25);
  assert.equal(worklet.position, 12004);
  assert.equal(messages.at(-1).epoch, 2);
  command("pause");
  assert.equal(play(200), 0);
  assert.equal(worklet.position, 12004);
  command("unpause");
  assert.equal(play(1), 0.25);
});

test("queued blocks keep their rate, and the final partial queue drains before a single end event", () => {
  const { worklet, command, feed, play, messages } = fixture();
  feed(1);
  command("rate", { rate: 2 });
  feed(2); // first reply was requested before the rate change
  feed(1, null);
  assert.equal(play(3 * 32), 1);
  assert.ok(Math.abs(worklet.position - 4 * 4096 / 48) < 0.01);
  assert.equal(play(50), 0);
  assert.equal(messages.filter(m => m.type === "ended").length, 1);
});

test("a full 48 kHz queue covers a three-second decoder stall without pausing", () => {
  const { worklet, feed, play, requests, messages } = fixture();
  feed(47);
  assert.equal(requests.length, 0);
  assert.equal(play(1125), 1);
  assert.ok(Math.abs(worklet.position - 3000) < 0.01);
  assert.equal(messages.some(m => m.waiting), false);
  assert.equal(requests.length, 1);
});
