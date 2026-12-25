import React, { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Brand } from "./Library";
import { api } from "./api";

const messages = {
  waiting: "用微信扫一扫，输入家庭密码",
  scanned: "已扫码，请在手机上登录",
  verifying: "正在验证，请稍候…",
  reconnect: "连接中断，正在重新连接…",
};
export function CarLogin({ onLogin, manual }) {
  const [site, setSite] = useState(location.origin);
  const [pair, setPair] = useState(null);
  const [status, setStatus] = useState("waiting");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true,
      consumed = false,
      creds,
      timer,
      clock;
    function cancel() {
      if (creds && !consumed) void api("/api/pair/cancel", creds, { keepalive: true }).catch(() => {});
    }
    function fail(message) {
      setError(message);
      clearInterval(clock);
      clearTimeout(timer);
    }
    async function poll() {
      if (!active) return;
      try {
        const result = await api("/api/pair/poll", creds, { signal: AbortSignal.timeout?.(10000) });
        if (!active) return;
        if (result.status === "done") {
          consumed = true;
          clearInterval(clock);
          const session = await api("/api/session");
          if (!session.user) throw new Error("请允许车机浏览器在本次访问期间使用 Cookie");
          if (active) onLogin(session);
          return;
        }
        setStatus(result.status);
      } catch (err) {
        if (!active) return;
        if (consumed || err.status === 410 || err.status === 403 || err.status === 503)
          return fail(err.message);
        setStatus("reconnect");
      }
      timer = setTimeout(poll, manual ? 1500 : 950);
    }
    setError("");
    setPair(null);
    setStatus("waiting");
    api("/api/pair/start", {})
      .then(({ code, proof, digits, ttl, site }) => {
        setSite(site || location.origin);
        creds = { code, proof };
        if (!active) return cancel();
        const end = Date.now() + ttl;
        setPair({ code, digits });
        setSeconds(Math.ceil(ttl / 1000));
        clock = setInterval(() => {
          const left = Math.ceil((end - Date.now()) / 1000);
          if (left <= 0) return fail("二维码已过期");
          setSeconds(left);
        }, 1000);
        timer = setTimeout(poll, manual ? 1500 : 950);
      })
      .catch((err) => {
        if (active) fail(err.message);
      });
    return () => {
      active = false;
      clearTimeout(timer);
      clearInterval(clock);
      cancel();
    };
  }, [revision, onLogin]);
  return (
    <main className="login-shell">
      <section className="pair-panel">
        <div className="pair-qr">
          {error ? (
            <>
              <p role="alert">{error}</p>
              <button className="primary" onClick={() => refresh((n) => n + 1)}>
                刷新二维码
              </button>
            </>
          ) : pair ? (
            <QRCodeSVG
              value={site + "/#pair=" + pair.code}
              size={264}
              marginSize={4}
              level="M"
              title="车机登录二维码"
            />
          ) : (
            "正在生成二维码…"
          )}
        </div>
        <div className="login">
          <Brand />
          <h1>微信扫码登录</h1>
          <p aria-live="polite">
            {error
              ? "请刷新二维码后重新扫码"
              : !manual && status === "waiting"
                ? "用已绑定的手机扫码，自动进入你的账户"
                : !manual && status === "scanned"
                  ? "已扫码，正在识别账户…"
                  : messages[status]}
          </p>
          {pair && !error && (
            <div className="pair-match">
              核对码 <strong>{pair.digits}</strong>
              <small>
                {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} 后失效
              </small>
            </div>
          )}
          {manual ? (
            <button className="login-switch" onClick={manual}>
              使用 Emby 账号登录
            </button>
          ) : (
            <p className="key-hint">首次使用，请先扫描家庭管理员提供的绑定码。</p>
          )}
        </div>
      </section>
    </main>
  );
}
