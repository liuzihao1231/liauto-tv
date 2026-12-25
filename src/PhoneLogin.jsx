import { PhoneKey } from "./PhoneKey";
import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./api";
import { Brand } from "./Library";
import "./styles.css";

const code = /^#pair=([a-zA-Z0-9_-]{32})(?:[?&#]|$)/.exec(location.hash)?.[1];
const token = /^#bind=([a-zA-Z0-9_-]{32})(?:[?&#]|$)/.exec(location.hash)?.[1];
const expired = "二维码已失效，请在车机上刷新后重新扫码";
function PhoneLogin() {
  const [pair, setPair] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [setup, setSetup] = useState(false);
  const [message, setMessage] = useState("");
  const secret = useRef("");
  const timer = useRef();
  const [success, setSuccess] = useState(false);
  function finish(text) {
    clearTimeout(timer.current);
    secret.current = "";
    setPair(null);
    setMessage(text);
  }
  useEffect(() => {
    if (!code || !window.isSecureContext) return finish("请用微信扫描车机 HTTPS 登录页面的二维码");
    api("/api/pair/scan", { code })
      .then(({ digits, ttl, phoneOnly }) => {
        if (phoneOnly) {
          setPair({ digits, phoneOnly });
          return;
        }
        setPair({ digits });
        timer.current = setTimeout(() => finish(expired), ttl);
      })
      .catch((err) => finish(err.message));
    return () => clearTimeout(timer.current);
  }, []);
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const passphrase = setup ? secret.current : form.get("passphrase");
      const result = await api("/api/pair/login", {
        code,
        passphrase,
        remember: form.has("remember"),
        ...(setup ? { username: form.get("username"), password: form.get("password") } : {}),
      });
      if (result.setup) {
        secret.current = passphrase;
        setSetup(true);
        return;
      }
      setSuccess(true);
      finish("车机会自动登录，请回到车机选择头像。");
      history.replaceState(null, "", location.pathname);
    } catch (err) {
      if (err.status === 410) finish(expired);
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  if (pair?.phoneOnly) return <PhoneKey code={code} digits={pair.digits} />;
  return (
    <main className="login-shell">
      <form className="login phone-login" method="post" onSubmit={submit}>
        <Brand />
        {!pair ? (
          <>
            <h1>{message ? (success ? "验证通过" : "无法登录") : "正在连接车机…"}</h1>
            <p role="status">{message}</p>
          </>
        ) : (
          <>
            <h1>{setup ? "关联 Emby 片库" : "登录车机"}</h1>
            <div className="pair-match">
              核对码 <strong>{pair.digits}</strong>
            </div>
            <p>
              {setup
                ? "首次关联或授权失效时需登录一次 Emby。以后扫码只需家庭密码。"
                : "请确认数字与面前的车机一致。请勿使用他人转发的二维码。"}
            </p>
            {setup ? (
              <div key="emby">
                <label>
                  Emby 用户名
                  <input name="username" required autoComplete="username" autoCapitalize="none" />
                </label>
                <label>
                  Emby 密码
                  <input name="password" required type="password" autoComplete="current-password" />
                </label>
              </div>
            ) : (
              <label key="home">
                家庭密码
                <input
                  name="passphrase"
                  type="password"
                  required
                  autoComplete="current-password"
                  maxLength={256}
                />
              </label>
            )}
            <label className="remember-device">
              <input type="checkbox" name="remember" />
              <span>
                记住这台车机<small>90 天内免登录，仅在信任的车机上勾选</small>
              </span>
            </label>
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy}>
              {busy ? "正在验证…" : setup ? "关联并登录车机" : "登录车机"}
            </button>
          </>
        )}
      </form>
    </main>
  );
}
createRoot(document.getElementById("root")).render(token ? <PhoneKey token={token} /> : <PhoneLogin />);
