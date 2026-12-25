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
  const [stopped, setStopped] = useState(false);
  // In-app QR scanners can set a cross-origin referrer. Require a visible
  // confirmation before signing, never infer trust from the user agent.
  const [confirmScreen, setConfirmScreen] = useState(() => {
    if (token || !document.referrer) return false;
    try {
      return new URL(document.referrer).origin !== location.origin;
    } catch {
      return true;
    }
  });
  useEffect(() => {
    let active = true;
    let started = false;
    async function start() {
      if (!active || started || document.visibilityState !== "visible") return;
      started = true;
      try {
        if (!window.isSecureContext || window.top !== window.self)
          throw new Error("请直接扫描屏幕上的二维码");
        if (token) {
          setReady(await api("/api/pair/invitation", { token }));
          return;
        }
        const key = await deviceKey();
        if (!key) {
          setReady({ unbound: true });
          return;
        }
        if (confirmScreen) return;
        const signed = await proof(key, "liauto:login:" + code + ":0");
        if (!active) return;
        if (document.visibilityState !== "visible") {
          started = false;
          return;
        }
        const answer = await api("/api/pair/login", { code, remember: false, ...signed });
        setDone(answer);
        history.replaceState(null, "", location.pathname);
      } catch (err) {
        if (active) setError(err.message);
      }
    }
    document.addEventListener("visibilitychange", start);
    void start();
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", start);
    };
  }, [token, code, confirmScreen]);
  async function disconnect() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/pair/disconnect", { disconnect: done.disconnect });
      setStopped(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const key = await deviceKey(true);
      const answer = await api("/api/pair/bind", { token, ...(await proof(key, "liauto:bind:" + token)) });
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
        {stopped ? (
          <>
            <h1>已退出这次登录</h1>
            <p>手机绑定和其他设备的登录不受影响。</p>
          </>
        ) : done ? (
          token ? (
            <>
              <h1>绑定成功</h1>
              <p>现在请用这台手机的微信扫描登录码。</p>
            </>
          ) : (
            <>
              <h1>已登录 · {done.account}</h1>
              <div className="pair-match">
                核对码 <strong>{digits}</strong>
              </div>
              <p>屏幕会自动进入你的账户。若不是你面前的设备，请立即退出。</p>
              <button className="primary" disabled={busy} onClick={disconnect}>
                {busy ? "正在退出…" : "退出这次登录"}
              </button>
              {done.sponsor && <Sponsor sponsor={done.sponsor} />}
            </>
          )
        ) : confirmScreen && !ready && !error ? (
          <>
            <h1>请核对面前的屏幕</h1>
            <div className="pair-match">
              核对码 <strong>{digits}</strong>
            </div>
            <p>只在你面前的登录页显示相同数字时确认。如果收到的是别人发来的链接或图片，请关闭此页。</p>
            <button className="primary" onClick={() => setConfirmScreen(false)}>
              数字一致，确认登录
            </button>
          </>
        ) : !ready ? (
          <h1>{error ? "无法继续" : token ? "正在验证…" : "正在自动登录…"}</h1>
        ) : ready.unbound ? (
          <>
            <h1>这台手机还未绑定</h1>
            <p>请先用微信扫描家庭后台或已绑定手机生成的绑定码，再扫描登录码。</p>
          </>
        ) : (
          <form onSubmit={submit}>
            <h1>绑定这台手机</h1>
            <div className="key-name">{ready.name}</div>
            <p>
              绑定后，用微信扫描任意设备的登录码都会直接登录这个账户。只扫自己面前的屏幕，别打开他人发来的登录链接或二维码。
            </p>
            <button className="primary" disabled={busy}>
              {busy ? "正在验证…" : "确认绑定"}
            </button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </main>
  );
}
