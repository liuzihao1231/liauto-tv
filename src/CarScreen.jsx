import React, { useEffect, useRef, useState } from "react";
import { activeElement, enterFullscreen, identifyDisplay, leaveFullscreen, viewport } from "./fullscreen.js";

export const car = identifyDisplay(navigator, screen, devicePixelRatio);
const root = document.documentElement;
const supported = !!(root.requestFullscreen || root.webkitRequestFullscreen);
const enabled = document.fullscreenEnabled ?? document.webkitFullscreenEnabled ?? supported;
const size = (box) => (box ? box.width + " × " + box.height : "—");

function useFullscreen(transient = false) {
  const [active, setActive] = useState(!!activeElement());
  const [error, setError] = useState("");
  const [before, setBefore] = useState(null);
  const [during, setDuring] = useState(null);
  const [now, setNow] = useState(viewport);
  useEffect(() => {
    if (!transient || !error) return;
    const timer = setTimeout(() => setError(""), 4000);
    return () => clearTimeout(timer);
  }, [transient, error]);
  const owned = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    function sync() {
      const full = !!activeElement();
      const current = viewport();
      setNow(current);
      setActive(full);
      if (full) {
        setDuring(current);
        setError("");
      }
    }
    function changed() {
      pending.current = false;
      if (!activeElement()) owned.current = false;
      sync();
    }
    function failed() {
      pending.current = false;
      setError("浏览器未允许全屏，可使用浏览器自带的全屏按钮");
    }
    const events = {
      fullscreenchange: changed,
      webkitfullscreenchange: changed,
      fullscreenerror: failed,
      webkitfullscreenerror: failed,
    };
    for (const [type, handler] of Object.entries(events)) document.addEventListener(type, handler);
    window.addEventListener("resize", sync);
    return () => {
      for (const [type, handler] of Object.entries(events)) document.removeEventListener(type, handler);
      window.removeEventListener("resize", sync);
      if (owned.current && activeElement() === root) void leaveFullscreen().catch(() => {});
      owned.current = false;
    };
  }, []);
  async function toggle() {
    if (pending.current) return;
    if (!supported || !enabled) {
      setError("当前浏览器未开放网页全屏，请使用浏览器自带的全屏按钮");
      return;
    }
    pending.current = true;
    setError("");
    try {
      if (activeElement()) {
        await leaveFullscreen();
      } else {
        setBefore(viewport());
        setDuring(null);
        owned.current = true;
        await enterFullscreen(root);
        if (!owned.current && activeElement() === root) await leaveFullscreen();
      }
    } catch {
      setError(
        activeElement() ? "无法退出全屏，请使用浏览器返回键" : "浏览器未允许全屏，可使用浏览器自带的全屏按钮",
      );
    } finally {
      pending.current = false;
    }
  }
  return { active, error, toggle, before, during, now };
}

export function PlayerFullscreen() {
  const { active, error: notice, toggle } = useFullscreen(true);
  return (
    <>
      <button className="fullscreen-button" onClick={toggle}>
        {active ? "退出全屏" : "全屏"}
      </button>
      {notice && (
        <span className="screen-notice" role="status">
          {notice}
        </span>
      )}
    </>
  );
}

export function CarScreen({ onBack }) {
  const { active, error, toggle, before, during, now } = useFullscreen();
  const delta = during && before ? during.height - before.height : 0;
  const change = delta
    ? "，可用高度" + (delta > 0 ? "增加 " : "减少 ") + Math.abs(delta) + " 像素"
    : during && before && before.width !== during.width
      ? "，可用宽度已变化"
      : "，可用区域未变。浏览器可能保留了地址栏。";
  const result =
    error ||
    (!during
      ? "请停车后测试。浏览器会收到隐藏地址栏的请求。"
      : (active ? "已进入全屏" : "已退出全屏，上次测试") + change);
  const info = [
    ["屏幕尺寸", size(screen)],
    ["设备像素比", devicePixelRatio.toFixed(2)],
    ["触控点数", navigator.maxTouchPoints ?? "未知"],
    [
      "全屏接口",
      !supported ? "不支持" : !enabled ? "未允许" : root.requestFullscreen ? "标准 API" : "WebKit",
    ],
    ["视频解码", typeof VideoDecoder !== "undefined" ? "支持 WebCodecs" : "未检测到 VideoDecoder"],
    [
      "音频处理",
      typeof AudioWorkletNode !== "undefined" && window.isSecureContext
        ? "支持 AudioWorklet"
        : "未检测到 AudioWorklet",
    ],
  ];
  return (
    <main className="car-check">
      <header>
        <button className="fullscreen-button" onClick={onBack || (() => location.assign("/"))}>
          {onBack ? "返回片库" : "打开播放器"}
        </button>
        <h1>车机检测</h1>
        <span>{car || "未识别为车机"}</span>
      </header>
      <section className="check-result">
        <div>
          <h2>全屏测试</h2>
          <p role="status">{result}</p>
        </div>
        <button className="primary" onClick={toggle}>
          {active ? "退出全屏" : "测试全屏"}
        </button>
        <dl>
          {[
            ["全屏前", before],
            ["全屏时", during],
            ["当前可用区域", now],
          ].map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{size(value)}</dd>
            </div>
          ))}
        </dl>
      </section>
      <dl className="check-info">
        {info.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        <div className="check-ua">
          <dt>浏览器标识</dt>
          <dd>{navigator.userAgent}</dd>
        </div>
      </dl>
      <footer>尺寸单位为 CSS 像素。设备识别仅供参考，检测结果只在本页显示。</footer>
    </main>
  );
}
