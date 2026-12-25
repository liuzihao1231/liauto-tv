import React, { useEffect, useState, useRef } from "react";
import { QRCodeSVG, QRCodeCanvas } from "qrcode.react";
import { deviceKey, proof } from "./deviceKey";
import { api } from "./api";
import { Brand } from "./Library";
import "./styles.css";

export function Invitation({ invite }) {
  const canvas = useRef(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.ceil((invite.expires - now) / 1000);
  if (seconds <= 0) return <p role="status">绑定码已过期，请重新生成。</p>;
  return (
    <div className="binding-qr">
      <QRCodeSVG value={invite.url} size={236} marginSize={4} level="M" title="手机绑定码" />
      <p>请用对方手机的微信扫一扫，{seconds} 秒内有效</p>
      <div hidden>
        <QRCodeCanvas ref={canvas} value={invite.url} size={720} marginSize={4} level="M" />
      </div>
      <button
        type="button"
        className="save-qr"
        onClick={() => {
          const link = document.createElement("a");
          link.download = (invite.name || "账户") + "-一次性绑定码.png";
          link.href = canvas.current.toDataURL("image/png");
          link.click();
        }}
      >
        保存绑定码图片
      </button>
      <small>仅发给本人，扫码绑定后即失效。</small>
    </div>
  );
}
function Sponsor({ sponsor }) {
  const [invite, setInvite] = useState(null),
    [error, setError] = useState("");
  if (invite) return <Invitation invite={invite} />;
  return (
    <details className="sponsor">
      <summary>授权另一台手机</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const name = new FormData(e.currentTarget).get("name");
            setInvite(await api("/api/pair/invite", { sponsor, name }));
          } catch (err) {
            setError(err.message);
          }
        }}
      >
        <label>
          新账户名称
          <input name="name" required maxLength={12} placeholder="请输入新成员昵称" />
        </label>
        <button className="primary">生成一次性绑定码</button>
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  );
}
export function PhoneKey({ code, digits, token }) {
  const [ready, setReady] = useState(null),
    [error, setError] = useState(""),
    [done, setDone] = useState(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    (async () => {
      if (!window.isSecureContext) throw new Error("请使用 HTTPS 页面扫码");
      if (token) setReady(await api("/api/pair/invitation", { token }));
      else setReady({ key: await deviceKey() });
    })().catch((err) => setError(err.message));
  }, [token]);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      let answer;
      if (token) {
        const key = await deviceKey(true);
        answer = await api("/api/pair/bind", { token, ...(await proof(key, "liauto:bind:" + token)) });
      } else {
        const remember = new FormData(event.currentTarget).has("remember");
        const signed = await proof(ready.key, "liauto:login:" + code + ":" + (remember ? 1 : 0));
        answer = await api("/api/pair/login", { code, remember, ...signed });
      }
      setDone(answer);
      history.replaceState(null, "", location.pathname);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login-shell">
      <section className="login phone-login">
        <Brand />
        {done ? (
          <>
            <h1>{token ? "绑定成功" : "已授权车机"}</h1>
            <p>{token ? "现在请用这台手机的微信扫描车机登录码。" : "请回到车机，已自动进入绑定账户。"}</p>
            {done.sponsor && <Sponsor sponsor={done.sponsor} />}
          </>
        ) : !ready ? (
          <h1>{error ? "无法继续" : "正在验证…"}</h1>
        ) : !token && !ready.key ? (
          <>
            <h1>这台手机还未绑定</h1>
            <p>请先用微信扫描家庭后台或已绑定手机生成的绑定码，再扫描车机登录码。</p>
          </>
        ) : (
          <form onSubmit={submit}>
            {token ? (
              <>
                <h1>绑定这台手机</h1>
                <div className="key-name">{ready.name}</div>
                <p>以后扫码将直接进入这个账户，续播记录单独保存。请确认账户和邀请来源。</p>
              </>
            ) : (
              <>
                <h1>确认登录车机</h1>
                <div className="pair-match">
                  核对码 <strong>{digits}</strong>
                </div>
                <p>请确认数字与面前的车机一致。请勿授权他人转发的二维码。</p>
                <label className="remember-device">
                  <input type="checkbox" name="remember" />
                  <span>
                    记住这台车机<small>仅在信任的车机上勾选，有效期 90 天</small>
                  </span>
                </label>
              </>
            )}
            <button className="primary" disabled={busy}>
              {busy ? "正在验证…" : token ? "确认绑定" : "登录车机"}
            </button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </main>
  );
}
