import test from "node:test";
import assert from "node:assert/strict";
import { identifyDisplay, enterFullscreen } from "../src/fullscreen.js";

test("explicit car identifiers and anonymous touch displays remain distinct", () => {
  const identify = (userAgent, maxTouchPoints = 0, ratio = 1.53) =>
    identifyDisplay({ userAgent, maxTouchPoints }, { width: 1254, height: 784 }, ratio);
  const linux = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/148.0.0.0 Safari/537.36";
  assert.equal(identify(linux, 16), "疑似车机 · 触控大屏");
  assert.equal(identify(linux), null);
  assert.equal(identify(linux, 16, 1), null);
  assert.equal(identify("Android; LiAuto/1.0"), "理想车机");
  assert.equal(identify(linux + " Tesla/1.0"), "特斯拉车机");
  assert.equal(identify("Mozilla/5.0 (Android) Mobile Safari", 10), null);
});

test("request navigation UI hiding, allow older APIs and respect denied permission", async () => {
  const calls = [];
  await enterFullscreen({
    requestFullscreen(options) {
      calls.push(options);
      if (options) throw new TypeError();
    },
  });
  assert.deepEqual(calls, [{ navigationUI: "hide" }, undefined]);
  let attempts = 0;
  await assert.rejects(
    enterFullscreen({
      async requestFullscreen() {
        attempts++;
        throw new DOMException("blocked", "NotAllowedError");
      },
    }),
    /blocked/,
  );
  assert.equal(attempts, 1);
  let invoked = false;
  await enterFullscreen({
    webkitRequestFullscreen() {
      invoked = true;
    },
  });
  assert.equal(invoked, true);
  await assert.rejects(enterFullscreen({}), /unsupported/);
});
