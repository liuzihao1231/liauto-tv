import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Brand } from "./Library";
import { Invitation } from "./PhoneKey";
import "./manager.css";

const key = location.hash.match(/^#admin=([A-Za-z0-9_-]{32})$/)?.[1] || localStorage.getItem("manager");
history.replaceState(null, "", "/");
document.title = "家庭设备管理";
async function request(path, body = {}) {
  const response = await fetch("/manage/" + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-key": key || "" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || result.error || "请重新打开管理页");
  if (key) localStorage.setItem("manager", key);
  return result;
}
const date = (value) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "尚未登录";
function Manager() {
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [name, setName] = useState(""),
    [invite, setInvite] = useState(null),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  async function refresh() {
    const current = await request("list");
    setData(current);
    if (invite && !current.pending.some((p) => p.token === invite.token)) {
      setInvite(null);
      setNotice(
        current.phones.some((p) => p.name === invite.name && p.created >= invite.start)
          ? "绑定成功，手机已加入列表。"
          : "绑定码已失效。",
      );
    }
  }
  useEffect(() => {
    const load = () => refresh().catch((err) => setError(err.message));
    load();
    if (!key) return;
    const timer = setInterval(load, invite ? 1800 : 8000);
    return () => clearInterval(timer);
  }, [invite]);
  async function action(path, body) {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const result = await request(path, body);
      if (path === "invite") {
        setInvite({
          ...result,
          token: result.url.split("#bind=")[1],
          name: result.name,
          start: result.expires - 180000,
        });
        setName("");
      }
      if (path === "cancel") setInvite(null);
      if (path === "revoke") setNotice("已撤销绑定，相关车机会在下次请求时退出。");
      const current = await request("list");
      setData(current);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="mgr">
      <header>
        <Brand />
        <span>
          <i />
          家庭局域网
        </span>
      </header>
      <h1>家庭账户管理</h1>
      <p>每人一个账户。微信绑定后，扫码直接进入自己的片库和续播记录。</p>
      {error && <p role="alert">{error}</p>}
      {data && (
        <div className="mgr-grid">
          <section>
            <h2>
              家庭账户 <span>{data.members.length} / 8</span>
            </h2>
            {data.members.map((m) => {
              const devices = data.phones.filter((p) => p.member === m.id);
              return (
                <div className="mgr-record" key={m.id}>
                  <article>
                    <div className="mgr-person">{Array.from(m.name)[0]}</div>
                    <div className="mgr-info">
                      <strong>{m.name}</strong>
                      <small>{devices.length ? "已绑定 " + devices.length + " 台手机" : "未绑定手机"}</small>
                    </div>
                    <button
                      onClick={() => {
                        const next = prompt("修改账户名称", m.name);
                        if (next?.trim()) action("rename", { id: m.id, name: next });
                      }}
                    >
                      改名
                    </button>
                    <button
                      className="mgr-bind"
                      disabled={busy || !!invite}
                      onClick={() => action("invite", { member: m.id })}
                    >
                      绑定手机
                    </button>
                  </article>
                  {devices.map((p) => (
                    <div className="mgr-device" key={p.id}>
                      <small>
                        绑定于 {date(p.created)}　上次登录　{date(p.last)}
                      </small>
                      <button
                        className="mgr-danger"
                        onClick={() => {
                          if (
                            confirm(
                              "撤销「" + m.name + "」的这台手机？由它登录的车机也会退出，观看记录会保留。",
                            )
                          )
                            action("revoke", { id: p.id });
                        }}
                      >
                        撤销
                      </button>
                    </div>
                  ))}
                </div>
              );
            })}
            {data.pending.length > 0 && (
              <>
                <h2>
                  等待绑定 <span>{data.pending.length}</span>
                </h2>
                {data.pending.map((p) => (
                  <article key={p.token}>
                    <div className="mgr-info">
                      <strong>{p.name}</strong>
                      <small>{date(p.expires)} 失效</small>
                    </div>
                    <button onClick={() => action("cancel", { token: p.token })}>取消邀请</button>
                  </article>
                ))}
              </>
            )}
            {notice && <p role="status">{notice}</p>}
          </section>
          <aside>
            {invite ? (
              <>
                <h2>绑定「{invite.name}」</h2>
                <Invitation invite={invite} />
                <button onClick={() => action("cancel", { token: invite.token })}>取消本次绑定</button>
              </>
            ) : (
              <>
                <h2>创建账户</h2>
                <p>输入新成员昵称，创建账户并生成专属绑定码。</p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    action("invite", { name });
                  }}
                >
                  <label>
                    账户名称
                    <input
                      value={name}
                      maxLength={12}
                      required
                      onChange={(e) => setName(e.target.value)}
                      placeholder="请输入昵称"
                    />
                  </label>
                  <button className="primary" disabled={busy || !name.trim() || data.members.length >= 8}>
                    创建并生成绑定码
                  </button>
                </form>
                <small>每个绑定码仅限一台手机使用，3 分钟内有效。已绑定手机也能邀请其他家人。</small>
              </>
            )}
          </aside>
        </div>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")).render(<Manager />);
