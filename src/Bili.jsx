import React, { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { api } from "./api";
import { formatTime } from "./formatTime";
import "./bili.css";

export function Binding({ member, close, complete, service = "bili" }) {
  const tencent = service === "tencent";
  const prefix = tencent ? "/api/tencent/" : "/api/bili/";
  const label = tencent ? "腾讯视频" : "B 站";
  const [qr, setQr] = useState(null),
    [state, setState] = useState("waiting"),
    [error, setError] = useState(""),
    [refresh, renew] = useState(0);
  useEffect(() => {
    let current = true,
      code,
      timer,
      finished = false;
    const cancel = () => {
      if (code && !finished) void api(prefix + "cancel", { id: code }, { keepalive: true }).catch(() => {});
    };
    const failed = (err) => {
      if (current) setError(err.message);
    };
    const escape = (e) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", escape);
    async function poll() {
      try {
        const answer = await api(prefix + "poll", { id: code });
        if (!current) return;
        if (answer.state === "bound") {
          finished = true;
          complete(answer.name);
          return;
        }
        setState(answer.state);
        timer = setTimeout(poll, 2200);
      } catch (err) {
        failed(err);
      }
    }
    setQr(null);
    setError("");
    setState("waiting");
    api(prefix + "qr", {})
      .then(({ id, url }) => {
        code = id;
        if (!current) return cancel();
        setQr(url);
        timer = setTimeout(poll, 2100);
      })
      .catch(failed);
    return () => {
      current = false;
      clearTimeout(timer);
      cancel();
      window.removeEventListener("keydown", escape);
    };
  }, [refresh]);
  return (
    <div
      className="picker-shade"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section
        className="bili-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tencent ? "绑定腾讯视频账号" : "绑定 B 站账号"}
      >
        <div>
          {error ? (
            <>
              <p role="alert">{error}</p>
              <button className="primary" onClick={() => renew((v) => v + 1)}>
                刷新绑定码
              </button>
            </>
          ) : qr ? (
            <QRCodeSVG title={label + "登录码"} value={qr} size={224} marginSize={4} level="M" />
          ) : (
            <p>正在获取二维码…</p>
          )}
        </div>
        <div>
          <small>家庭账户 · {member.name}</small>
          <h2>
            {state === "scanned"
              ? "请在 " + label + " App 确认"
              : tencent
                ? "用腾讯视频 App 扫码"
                : "用哔哩哔哩 App 扫码"}
          </h2>
          <p>
            {tencent
              ? "请核对上方家庭账户。绑定后仍只播放可用的免费内容。"
              : "请使用自己的 B 站账号。绑定后，推荐和历史记录会跟随当前家庭账户。"}
          </p>
          <button className="fullscreen-button" autoFocus onClick={close}>
            取消
          </button>
        </div>
      </section>
    </div>
  );
}
const tabs = { feed: "推荐", popular: "热门", resume: "本站续播", history: "B 站历史" };
export function Tile({ item, select }) {
  const [broken, setBroken] = useState(false);
  return (
    <button className="poster" onClick={() => select(item)}>
      <div className="art">
        {item.image && !broken ? (
          <img
            src={item.image}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setBroken(true)}
          />
        ) : (
          <span>{item.name}</span>
        )}
        {!!item.duration && <small>{formatTime(item.duration)}</small>}
        {item.position > 0 && item.duration > 0 && (
          <div className="progress">
            <div style={{ width: Math.min(100, (100 * item.position) / item.duration) + "%" }} />
          </div>
        )}
      </div>
      <strong title={item.name}>{item.name}</strong>
      <span>
        {[
          item.author,
          item.page > 1 ? "P" + item.page : "",
          item.played ? "已看完" : item.position ? "看到 " + formatTime(item.position) : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </button>
  );
}

export function Bili({ member, select, revision, lastSave }) {
  const [account, setAccount] = useState(),
    [binding, setBinding] = useState(false),
    [term, setTerm] = useState(""),
    [items, setItems] = useState([]),
    [query, setQuery] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [next, setNext] = useState(""),
    [retry, setRetry] = useState(0);
  const focus = useRef(null);
  function view(name, search = "") {
    setQuery({ view: name, search, pages: [""] });
    setTerm(search);
  }
  function connected(name) {
    setBinding(false);
    setAccount(name);
    view(name ? "feed" : "popular");
  }
  useEffect(() => {
    let active = true;
    api("/api/bili/account")
      .then(({ name }) => {
        if (active) connected(name);
      })
      .catch((err) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!query) return;
    const c = new AbortController();
    const params = new URLSearchParams({
      view: query.view,
      search: query.search,
      cursor: query.pages.at(-1),
    });
    setBusy(true);
    setError("");
    setItems([]);
    setNext("");
    (async () => {
      await lastSave.current;
      if (c.signal.aborted) return;
      const data = await api("/api/bili/items?" + params, undefined, { signal: c.signal });
      if (!c.signal.aborted) {
        setNext(data.next);
        setItems(data.items);
      }
    })()
      .catch((err) => {
        if (!c.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false);
      });
    return () => c.abort();
  }, [query, revision, retry, lastSave]);
  async function unlink() {
    if (!window.confirm("解除当前家庭账户与 B 站的绑定？本站续播记录会保留。")) return;
    try {
      await api("/api/bili/unbind", {});
      connected(null);
    } catch (err) {
      setError(err.message);
    }
  }
  function turn(forward) {
    setQuery({ ...query, pages: forward ? [...query.pages, next] : query.pages.slice(0, -1) });
    focus.current?.scrollIntoView({ block: "start" });
  }
  return (
    <section className="catalog bili" ref={focus}>
      <header className="tools">
        <div className="heading">
          <h1>B 站</h1>
          {account && <span title={account}>{account}</span>}
          {account ? (
            <button onClick={unlink}>解绑</button>
          ) : (
            <button className="bind-action" onClick={() => setBinding(true)}>
              绑定 B 站账号
            </button>
          )}
        </div>
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (term.trim()) view("search", term.trim());
          }}
        >
          <input
            type="search"
            aria-label="搜索 B 站"
            value={term}
            maxLength={100}
            placeholder="搜索 B 站或输入 BV 号"
            onChange={(e) => setTerm(e.target.value)}
          />
          <button>搜索</button>
        </form>
      </header>
      <div className="bili-tabs">
        {Object.entries(tabs)
          .filter(([id]) => account || !["feed", "history"].includes(id))
          .map(([id, title]) => (
            <button key={id} aria-current={query?.view === id ? "page" : undefined} onClick={() => view(id)}>
              {title}
            </button>
          ))}
        {query?.view === "search" && <span>搜索结果</span>}
        {query?.view === "feed" && (
          <button className="more" onClick={() => turn(true)} disabled={busy || !next}>
            换一批
          </button>
        )}
        {account === null && <small>绑定后可看个人推荐和历史</small>}
      </div>
      {error ? (
        <div className="notice" role="alert">
          {error}{" "}
          <button
            className="fullscreen-button"
            onClick={() => (query ? setRetry((v) => v + 1) : location.reload())}
          >
            重试
          </button>
        </div>
      ) : busy || !query ? (
        <p className="notice">正在加载…</p>
      ) : !items.length ? (
        <p className="notice">{query.view === "resume" ? "暂无未看完的 B 站视频" : "暂无可播放的视频"}</p>
      ) : (
        <div className="posters">
          {items.map((item) => (
            <Tile key={item.id} item={item} select={select} />
          ))}
        </div>
      )}
      {query && !busy && (next || query.pages.length > 1) && (
        <div className="paging">
          <button disabled={query.pages.length === 1} onClick={() => turn(false)}>
            上一页
          </button>
          第 {query.pages.length} 页
          <button disabled={!next} onClick={() => turn(true)}>
            下一页
          </button>
        </div>
      )}
      {binding && <Binding member={member} close={() => setBinding(false)} complete={connected} />}
    </section>
  );
}
