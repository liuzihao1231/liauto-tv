import { Tencent } from "./Tencent";
import { Bili } from "./Bili";
import { Portrait } from "./Family";
import React, { useEffect, useState } from "react";
import { formatTime } from "./formatTime";
import { api } from "./api";
export function Brand() {
  return (
    <div className="brand">
      <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
        <path
          d="M5 5h22v22H5Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinejoin="round"
          transform="rotate(-8 16 16)"
        />
        <path d="M13 10l9 6-9 6z" fill="currentColor" />
      </svg>
      Liauto TV
    </div>
  );
}

const names = {
  latest: "最近入库",
  drama: "红果短剧",
  bili: "B 站",
  tencent: "腾讯视频",
  iqiyi: "爱奇艺",
  resume: "继续观看",
  libraries: "媒体库",
  local: "本地视频",
};
const types = {
  Movie: "电影",
  Series: "剧集",
  Season: "季",
  Episode: "单集",
  Video: "视频",
  CollectionFolder: "媒体库",
  BoxSet: "合集",
};

function Poster({ item, open }) {
  const [broken, setBroken] = useState(false);
  const percent = item.duration ? Math.min(100, (item.position / item.duration) * 100) : 0;
  const detail = item.drama
    ? item.folder
      ? "共 " + item.count + " 集"
      : "第 " + item.number + " 集 · " + (item.position ? "看到 " + formatTime(item.position) : "从头播放")
    : item.type === "Episode"
      ? "第 " + (item.season ?? 1) + " 季 · 第 " + item.number + " 集"
      : [types[item.type], item.year, item.duration ? Math.ceil(item.duration / 60000) + " 分钟" : null]
          .filter(Boolean)
          .join(" · ");
  return (
    <button className="poster" onClick={() => open(item)}>
      <div className="art">
        {item.image && !broken ? (
          <img alt="" loading="lazy" src={item.image} onError={() => setBroken(true)} />
        ) : (
          <span>{item.name}</span>
        )}
        {item.drama && !item.folder && <small>红果短剧</small>}
        {item.played && <small>已看</small>}
        {percent > 0 && (
          <div className="progress">
            <div style={{ width: percent + "%" }} />
          </div>
        )}
      </div>
      <strong title={item.name}>{item.name}</strong>
      <span>{item.local ? item.path : detail}</span>
    </button>
  );
}

export function Library({ session, revision, lastSave, select, logout, member, switchMember }) {
  const [view, setView] = useState(session.enabled ? "latest" : "local");
  const [trail, setTrail] = useState([]);
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState([]);
  const [history, setHistory] = useState([]);
  const [historyError, setHistoryError] = useState("");
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const parent = trail.at(-1);
  const local = view === "local";
  const drama = view === "drama";
  const resume = session.drama && view === "resume" && !parent && !search && offset === 0;
  const resumed = resume ? history : [];
  const [cursors, setCursors] = useState([""]);
  const [next, setNext] = useState("");
  const resetPages = () => {
    setCursors([""]);
    setOffset(0);
  };
  const heading = parent?.name || (search ? "搜索结果" : names[view]);
  useEffect(() => {
    if (view === "bili" || view === "tencent" || view === "iqiyi") return;
    const controller = new AbortController();
    const query = new URLSearchParams({
      view,
      start: offset,
      cursor: drama ? cursors[offset] || "" : "",
      parent: parent?.id || "",
      search: parent ? "" : search,
    });
    setBusy(true);
    setItems([]);
    setTotal(0);
    setError("");
    setHistoryError("");
    setHistory([]);
    const pending = lastSave.current;
    const afterSave = Promise.resolve(pending).then((saved) => {
      if (controller.signal.aborted) return;
      if (lastSave.current === pending) lastSave.current = null;
      if (saved === false) setHistoryError("上次播放进度未保存");
    });
    const progress = async () => {
      if (!resume) return;
      await afterSave;
      if (controller.signal.aborted) return;
      const data = await api("/api/drama/resume", undefined, { signal: controller.signal });
      if (!controller.signal.aborted) setHistory(data.items);
    };
    const library = afterSave
      .then(() =>
        api(local ? "/api/videos" : (drama ? "/api/drama/items?" : "/api/emby/items?") + query, undefined, {
          signal: controller.signal,
        }),
      )
      .then((data) => {
        if (controller.signal.aborted) return;
        if (local) {
          const list = data.filter((v) => v.path.toLowerCase().includes(search.toLowerCase()));
          setItems(list.map((v) => ({ ...v, local: true })));
          setTotal(list.length);
        } else {
          setItems(data.items);
          setNext(data.cursor || "");
          setTotal(data.total);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    Promise.all([
      library,
      progress().catch(() => {
        if (!controller.signal.aborted) setHistoryError("短剧进度加载失败");
      }),
    ]).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [view, parent, search, offset, retry, revision, cursors, resume, lastSave]);
  function navigate(next) {
    setView(next);
    setTerm("");
    setSearch("");
    resetPages();
    setTrail([]);
  }
  function open(item) {
    if (!item.folder) return select(item);
    setTrail([...trail, { ...item, offset }]);
    setOffset(0);
  }
  return (
    <main className="app-shell">
      <aside className="library">
        <Brand />
        <nav aria-label="视频来源">
          {Object.entries(names)
            .filter(([key]) =>
              key === "iqiyi"
                ? session.iqiyi
                : key === "tencent"
                  ? session.tencent
                  : key === "bili"
                    ? session.bili
                    : key === "local"
                      ? session.local
                      : key === "drama"
                        ? session.drama
                        : session.enabled,
            )
            .map(([key, title]) => (
              <button
                key={key}
                aria-current={key === view ? "page" : undefined}
                onClick={() => navigate(key)}
              >
                {title}
              </button>
            ))}
        </nav>
        {session.user && (
          <div className="profile">
            {member ? (
              <button
                className="switch-member"
                onClick={
                  session.account ? () => logout().catch(() => setError("退出失败，请重试")) : switchMember
                }
                aria-label={(session.account ? "换人扫码，当前是" : "切换成员，当前是") + member.name}
              >
                <Portrait person={member} />
                <span>{member.name}</span>
                <b>{session.account ? "换人" : "切换"}</b>
              </button>
            ) : (
              <>
                <span>{session.user}</span>
                <button onClick={() => logout().catch(() => setError("退出失败，请重试"))}>退出</button>
              </>
            )}
          </div>
        )}
      </aside>
      {view === "tencent" || view === "iqiyi" ? (
        <Tencent
          platform={view}
          key={view + member.id}
          member={member}
          revision={revision}
          lastSave={lastSave}
          select={select}
        />
      ) : view === "bili" ? (
        <Bili key={member.id} member={member} revision={revision} lastSave={lastSave} select={select} />
      ) : (
        <section className="catalog">
          <header className="tools">
            <div className="heading">
              {parent && (
                <button
                  className="fullscreen-button"
                  onClick={() => {
                    setOffset(parent.offset);
                    setTrail(trail.slice(0, -1));
                  }}
                >
                  上一级
                </button>
              )}
              <h1>{heading}</h1>
              {!busy && !error && <span>{total + resumed.length} 项</span>}
            </div>
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                setSearch(term.trim());
                setTrail([]);
                resetPages();
              }}
            >
              <input
                type="search"
                value={term}
                onChange={(e) => {
                  setTerm(e.target.value);
                  if (!e.target.value && search) navigate(view);
                }}
                placeholder={drama ? "搜索红果短剧" : local ? "搜索本地视频" : "搜索 Emby 影片和剧集"}
                aria-label="搜索片库"
              />
              <button>搜索</button>
            </form>
          </header>
          {!busy && (historyError || error) && (
            <div className="profile" role="alert">
              {[historyError, error].filter(Boolean).join(" · ")}
              <button className="fullscreen-button" onClick={() => setRetry(retry + 1)}>
                重试
              </button>
            </div>
          )}
          {busy ? (
            <p className="notice">正在加载…</p>
          ) : items.length || resumed.length ? (
            <>
              {drama && parent ? (
                <div className="episode-grid">
                  {items.map((item, i) => (
                    <button
                      className="fullscreen-button"
                      key={item.id}
                      disabled={item.locked}
                      onClick={() => select({ ...item, episodes: items, episodeIndex: i })}
                    >
                      第 {item.number} 集{item.locked ? " · 锁定" : ""}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="posters">
                  {resumed.map((item) => (
                    <Poster key={"drama-" + item.series} item={item} open={open} />
                  ))}
                  {items.map((item) => (
                    <Poster key={item.id} item={item} open={open} />
                  ))}
                </div>
              )}
              {drama && !parent && (offset > 0 || next) && (
                <div className="paging">
                  <button disabled={!offset} onClick={() => setOffset(offset - 1)}>
                    上一页
                  </button>
                  第 {offset + 1} 页
                  <button
                    disabled={!next}
                    onClick={() => {
                      setCursors([...cursors.slice(0, offset + 1), next]);
                      setOffset(offset + 1);
                    }}
                  >
                    下一页
                  </button>
                </div>
              )}
              {!drama && !local && total > 48 && (
                <div className="paging">
                  <button disabled={!offset} onClick={() => setOffset(offset - 48)}>
                    上一页
                  </button>
                  {offset / 48 + 1} / {Math.ceil(total / 48)}
                  <button disabled={offset + 48 >= total} onClick={() => setOffset(offset + 48)}>
                    下一页
                  </button>
                </div>
              )}
            </>
          ) : error || historyError ? null : (
            <p className="notice">
              {search
                ? "没有找到匹配的影片"
                : view === "resume"
                  ? "暂无未看完的影片"
                  : local
                    ? "还没有已转码的本地视频"
                    : "这里暂时没有影片"}
            </p>
          )}
        </section>
      )}
    </main>
  );
}
