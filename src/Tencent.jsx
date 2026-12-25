import React, { useEffect, useState } from "react";
import { api } from "./api";
import { Binding, Tile } from "./Bili";

export function Tencent({ member, select, lastSave, revision }) {
  const [term, setTerm] = useState(""),
    [query, setQuery] = useState({ view: "clips", offset: 0 });
  const [result, setResult] = useState(null);
  const [account, setAccount] = useState(null);
  const [binding, setBinding] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    api("/api/tencent/account", undefined, { signal: c.signal })
      .then((data) => {
        if (!c.signal.aborted && data.enabled !== false) setAccount(data);
      })
      .catch((err) => {
        if (!c.signal.aborted && err.status === 409) setAccount({ invalid: true });
      });
    return () => c.abort();
  }, []);
  function connected(name) {
    setAccount({ name });
    setBinding(false);
    setQuery((q) => ({ ...q }));
  }
  async function unlink() {
    if (!window.confirm("解除当前家庭账户与腾讯视频的绑定？本站续播记录会保留。")) return;
    try {
      await api("/api/tencent/unbind", {});
      connected(null);
    } catch (err) {
      setResult({ error: err.message });
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setResult(null);
    (async () => {
      await lastSave.current;
      const data = await api("/api/tencent/items?" + new URLSearchParams(query), undefined, { signal });
      if (!signal.aborted) setResult(data);
    })().catch((e) => {
      if (!signal.aborted) setResult({ error: e.message });
    });
    return () => controller.abort();
  }, [query, revision, lastSave]);
  return (
    <section className="catalog bili">
      <header className="tools">
        <div className="heading">
          <h1>腾讯视频</h1>
          <span>{member.name} · 免费内容</span>
          {account &&
            (account.name || account.invalid ? (
              <button onClick={unlink}>{account.name || "授权失效"} · 解绑</button>
            ) : (
              <button className="bind-action" onClick={() => setBinding(true)}>
                绑定腾讯视频账号
              </button>
            ))}
        </div>
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (term.trim()) setQuery({ view: "search", query: term.trim(), offset: 0 });
          }}
        >
          <input
            type="search"
            aria-label="搜索腾讯视频"
            placeholder="粘贴腾讯视频免费单集或片段链接"
            maxLength={600}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
          <button>打开链接</button>
        </form>
      </header>
      <div className="bili-tabs">
        {Object.entries({ clips: "免费片段", resume: "本站续播" }).map(([view, title]) => (
          <button
            key={view}
            aria-current={query.view === view ? "page" : undefined}
            onClick={() => {
              setTerm("");
              setQuery({ view, offset: 0 });
            }}
          >
            {title}
          </button>
        ))}
        {query.offset > 0 && (
          <button onClick={() => setQuery({ ...query, offset: query.offset - 3 })}>上一批</button>
        )}
        {result?.more && (
          <button onClick={() => setQuery({ ...query, offset: query.offset + 3 })}>下一批</button>
        )}
      </div>
      {!result ? (
        <p className="notice">正在检查免费片源…</p>
      ) : result.error ? (
        <p className="notice" role="alert">
          {result.error}{" "}
          <button className="fullscreen-button" onClick={() => setQuery({ ...query })}>
            重试
          </button>
        </p>
      ) : result.items.length ? (
        <div className="posters">
          {result.items.map((item) => (
            <Tile key={item.id} item={item} select={select} />
          ))}
        </div>
      ) : (
        <p className="notice">
          {result.more
            ? "这批暂时无法播放，请点下一批。"
            : query.view === "resume"
              ? "暂无可续播的免费内容"
              : "暂时没有可播放的片段，可粘贴免费单集链接。"}
        </p>
      )}
      {binding && (
        <Binding service="tencent" member={member} close={() => setBinding(false)} complete={connected} />
      )}
    </section>
  );
}
