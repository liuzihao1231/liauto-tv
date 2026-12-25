import React, { useState, useEffect, useRef } from "react";
import { api } from "./api";
import { Tile } from "./Bili";
import { formatTime } from "./formatTime";

const tabs = {
  home: "精选",
  clips: "精选片段",
  tv: "电视剧",
  movie: "电影",
  doco: "纪录片",
  cartoon: "动漫",
  variety: "综艺",
  resume: "本站续播",
};
export function Tencent({ member, select, lastSave, revision, platform }) {
  const iq = platform === "iqiyi",
    title = iq ? "爱奇艺" : "腾讯视频",
    base = "/api/" + platform;
  const [line, setLine] = useState(iq ? "lx" : "direct");
  const [term, setTerm] = useState(""),
    [query, setQuery] = useState({ view: "home" }),
    [items, setItems] = useState([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [picker, setPicker] = useState(null);
  const details = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setBusy(true);
    setError("");
    setItems([]);
    (async () => {
      await lastSave.current;
      const data = await api(base + "/items?" + new URLSearchParams(query), undefined, { signal });
      if (!signal.aborted) setItems(data.items);
    })()
      .catch((e) => {
        if (!signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!signal.aborted) setBusy(false);
      });
    return () => {
      controller.abort();
      details.current?.abort();
    };
  }, [query, revision, lastSave]);
  useEffect(() => {
    const escape = (e) => {
      if (e.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);
  function dismiss() {
    details.current?.abort();
    setPicker(null);
  }
  function play(episodes, index) {
    dismiss();
    select({ ...episodes[index], episodes, episodeIndex: index });
  }
  async function open(item) {
    dismiss();
    const controller = (details.current = new AbortController());
    setPicker({ name: item.name });
    try {
      const query = new URLSearchParams({ cid: item.cid || "", vid: item.vid || "" });
      const data = await api(base + "/details?" + query, undefined, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const episodes = data.episodes.map((vid, i) => ({
        id: (iq ? "iq-" : "tx-") + vid,
        platform,
        line,
        vid,
        cid: data.cid,
        number: i + 1,
        name: data.name + (data.episodes.length > 1 ? " · 第 " + (i + 1) + " 集" : ""),
        position: data.last?.vid === vid ? data.last.position : 0,
      }));
      const last = episodes.findIndex((e) => e.vid === data.last?.vid && e.position > 0);
      if ((episodes.length === 1 && !item.clip) || item.tencent || item.platform)
        return play(episodes, Math.max(0, last));
      setPicker({
        name: data.name,
        clip: item.clip,
        episodes,
        last,
        requested: episodes.findIndex((e) => e.vid === item.vid),
      });
    } catch (e) {
      if (!controller.signal.aborted) setPicker({ name: item.name, error: e.message });
    }
  }
  return (
    <section className="catalog bili">
      <header className="tools">
        <div className="heading">
          <h1>{title}</h1>
          <span>
            {member.name} · {line === "lx" ? "LX 第三方线路 · 仅发送公开单集链接" : "公开片源"}
          </span>
        </div>
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (term.trim()) setQuery({ view: "search", query: term.trim() });
          }}
        >
          <input
            type="search"
            aria-label={"搜索" + title}
            placeholder={iq ? "粘贴爱奇艺单集链接" : "搜索频道片名或粘贴腾讯视频链接"}
            maxLength={600}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
          <button>搜索</button>
        </form>
      </header>
      <div className="bili-tabs">
        {Object.entries(iq ? { home: "公开样片", resume: "本站续播" } : tabs).map(([view, label]) => (
          <button
            key={view}
            aria-current={view === query.view ? "page" : undefined}
            onClick={() => {
              setTerm("");
              setQuery({ view });
            }}
          >
            {label}
          </button>
        ))}
        {query.view === "search" && <span>搜索结果</span>}
        {!iq && (
          <button
            style={{ marginLeft: "auto" }}
            onClick={() => setLine(line === "direct" ? "lx" : "direct")}
            aria-label="切换腾讯线路"
          >
            线路 · {line === "direct" ? "腾讯原线路" : "LX 解析"} ⇄
          </button>
        )}
      </div>
      {busy ? (
        <p className="notice">正在加载…</p>
      ) : error ? (
        <p role="alert" className="notice">
          {error}{" "}
          <button className="fullscreen-button" onClick={() => setQuery({ ...query })}>
            重试
          </button>
        </p>
      ) : items.length ? (
        <div className="posters">
          {items.map((i) => (
            <Tile
              key={i.id}
              item={{ ...i, author: i.count > 1 ? "第 " + i.number + " 集" : i.author }}
              select={open}
            />
          ))}
        </div>
      ) : (
        <p className="notice">
          {query.view === "resume"
            ? "暂无未看完的" + title
            : iq
              ? "可以粘贴爱奇艺免费单集链接。普通分享链接中的额外参数会自动去除。"
              : "频道里没有匹配内容，可以粘贴 v.qq.com 的专辑或单集链接。"}
        </p>
      )}
      {picker && (
        <div
          className="picker-shade"
          style={{ position: "fixed" }}
          onClick={(e) => {
            if (e.target === e.currentTarget) dismiss();
          }}
        >
          <section className="picker" role="dialog" aria-modal="true" aria-label="腾讯视频选集">
            <header>
              <strong>{picker.name}</strong>
              <button className="fullscreen-button" onClick={dismiss}>
                关闭
              </button>
            </header>
            {picker.error ? (
              <p role="alert">{picker.error}</p>
            ) : !picker.episodes ? (
              <p>正在获取分集…</p>
            ) : (
              <>
                {picker.last >= 0 && (
                  <button className="primary" onClick={() => play(picker.episodes, picker.last)}>
                    续播第 {picker.last + 1} 集 · {formatTime(picker.episodes[picker.last].position)}
                  </button>
                )}
                {picker.clip && (
                  <button
                    className="fullscreen-button"
                    onClick={() => open({ name: picker.name, vid: picker.clip })}
                  >
                    播放精选片段
                  </button>
                )}
                <p>共 {picker.episodes.length} 集 · 部分剧集可能需要会员或仅提供试看</p>
                <div className="episode-grid">
                  {picker.episodes.map((ep, i) => (
                    <button
                      className="fullscreen-button"
                      aria-current={
                        (picker.last >= 0 ? picker.last : picker.requested) === i ? "true" : undefined
                      }
                      key={ep.id}
                      onClick={() => play(picker.episodes, i)}
                    >
                      第 {ep.number} 集
                    </button>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
