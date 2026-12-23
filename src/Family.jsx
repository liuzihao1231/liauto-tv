import React, { useEffect, useState } from "react";
import { api } from "./api";

const faces = [
  ["橘猫", "#f6b562", "#ffdfa2", "#d27640"],
  ["小熊", "#a1dacc", "#995739", "#5d382a"],
  ["白兔", "#f1aac2", "#fff7ee", "#f3a4b1"],
  ["熊猫", "#b1c6ff", "#fdf8e9", "#292f38"],
  ["小狐", "#ffdb91", "#ee6942", "#9e3825"],
  ["考拉", "#b7dfec", "#91a9c0", "#e4edf4"],
  ["小狗", "#c1bbea", "#ffeacf", "#965538"],
  ["企鹅", "#86c6ed", "#283b55", "#ffa84c"],
];

export function Portrait({ person }) {
  const [broken, setBroken] = useState(false);
  return person.photo && person.usePhoto !== false && !broken ? (
    <img
      className="avatar"
      src={"/api/profiles/" + encodeURIComponent(person.id) + "/avatar"}
      alt=""
      onError={() => setBroken(true)}
    />
  ) : (
    <Avatar index={person.avatar} />
  );
}

function Avatar({ index }) {
  const [, bg, fur, detail] = faces[index];
  const pointed = index === 0 || index === 4;
  const dark = "#27212a";
  return (
    <svg className="avatar" viewBox="0 0 100 100" aria-hidden="true">
      <rect width="100" height="100" rx="28" fill={bg} />
      <ellipse cx="50" cy="107" rx="36" ry="32" fill={fur} />
      {[0, 1].map((side) => (
        <g key={side} transform={side ? "translate(100 0) scale(-1 1)" : ""}>
          {pointed ? (
            <>
              <path d="M15 49 Q8 10 17 14 Q33 19 41 33Z" fill={fur} />
              <path d="M19 38 17 21 32 31Z" fill={detail} />
            </>
          ) : index === 2 ? (
            <>
              <rect x="26" y="5" rx="10" width="19" height="45" fill={fur} transform="rotate(-14 36 42)" />
              <rect x="32" y="11" rx="4" width="7" height="28" fill={detail} transform="rotate(-14 36 42)" />
            </>
          ) : index === 6 ? (
            <ellipse cx="16" cy="49" rx="12" ry="24" fill={detail} transform="rotate(14 16 49)" />
          ) : (
            index !== 7 && (
              <>
                <circle cx="22" cy="34" r={index === 5 ? 20 : 15} fill={index === 3 ? detail : fur} />
                <circle cx="22" cy="34" r={index === 5 ? 13 : 9} fill={detail} />
              </>
            )
          )}
        </g>
      ))}
      <rect x="13" y={index === 2 ? 32 : 25} width="74" height={index === 2 ? 55 : 62} rx="31" fill={fur} />
      {index === 7 && (
        <path
          fill="#fff7e7"
          d="M20 64 Q20 35 37 38 Q45 38 50 48 Q55 38 63 38 Q80 35 80 64 Q80 88 50 88 Q20 88 20 64"
        />
      )}
      {index === 4 && <path d="M13 54 Q36 53 50 69 Q64 53 87 54 Q87 87 50 87 Q13 87 13 54" fill="#fff3d9" />}
      {index === 0 && (
        <path d="M38 27l2 9m10-10v12m12-11-2 9" stroke={detail} strokeWidth="5" strokeLinecap="round" />
      )}
      {index === 6 && <ellipse cx="31" cy="48" rx="14" ry="17" fill={detail} />}
      {index === 1 && <ellipse cx="50" cy="66" rx="19" ry="15" fill="#e4b289" />}
      {[0, 1].map((side) => (
        <g key={side} transform={side ? "translate(100 0) scale(-1 1)" : ""}>
          {index === 3 && (
            <ellipse cx="33" cy="55" rx="11" ry="13" fill={detail} transform="rotate(27 33 55)" />
          )}
          <ellipse cx="33" cy="54" rx="4" ry="5" fill={index === 3 ? "white" : dark} />
          <circle cx="32" cy="52" r="1.3" fill={index === 3 ? dark : "white"} />
          <ellipse cx="26" cy="65" rx="5" ry="3" fill="#fe928d" opacity=".72" />
        </g>
      ))}
      {index === 7 ? (
        <path d="M40 64 Q50 53 60 64 L50 72Z" fill={detail} />
      ) : (
        <>
          {index === 5 ? (
            <rect x="44" y="50" width="12" height="16" rx="6" fill={dark} />
          ) : (
            <path d="M44 60 Q50 56 56 60 Q56 64 50 66 Q44 64 44 60" fill={index === 2 ? detail : dark} />
          )}
          <path
            d="M50 65v3m-9 0q4 6 9 0 5 6 9 0"
            stroke={dark}
            strokeWidth="2.5"
            strokeLinecap="round"
            fill="none"
          />
        </>
      )}
    </svg>
  );
}

export function Family({ choose, logout, current }) {
  const [items, setItems] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api("/api/profiles", undefined, { signal: controller.signal })
      .then((data) => setItems(data.items))
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [reload]);
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await api("/api/profiles", draft);
      setItems(data.items);
      setDraft(null);
      setEditing(false);
      if (!draft.id) choose(data.member);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="family">
      {draft ? (
        <form className="member-form" onSubmit={save}>
          <h1>{draft.id ? "编辑成员" : "添加家庭成员"}</h1>
          <input
            required
            maxLength={12}
            placeholder="输入昵称"
            aria-label="昵称"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          <div className="face-options" role="group" aria-label="选择头像">
            {draft.photo && (
              <button
                type="button"
                aria-label="原头像"
                aria-pressed={draft.usePhoto !== false}
                onClick={() => setDraft({ ...draft, usePhoto: true })}
              >
                <Portrait person={{ ...draft, usePhoto: true }} />
              </button>
            )}
            {faces.map(([label], i) => (
              <button
                type="button"
                key={label}
                aria-label={label}
                aria-pressed={(!draft.photo || draft.usePhoto === false) && draft.avatar === i}
                onClick={() => setDraft({ ...draft, avatar: i, usePhoto: false })}
              >
                <Avatar index={i} />
              </button>
            ))}
          </div>
          {error && <p role="alert">{error}</p>}
          <footer>
            <button
              type="button"
              className="fullscreen-button"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setError("");
              }}
            >
              取消
            </button>
            <button className="primary" disabled={busy || !draft.name.trim()}>
              {draft.id ? "保存" : "创建并进入"}
            </button>
          </footer>
        </form>
      ) : (
        <section>
          <h1>{editing ? "编辑家庭成员" : "谁在观看？"}</h1>
          <p>{editing ? "选择头像即可修改昵称和头像" : "每位成员都有自己的 Emby 和红果观看记录"}</p>
          <div className="members">
            {items?.map((person) => (
              <button
                key={person.id}
                className="member"
                aria-label={person.name}
                aria-current={current === person.id ? "true" : undefined}
                onClick={() => (editing ? setDraft(person) : choose(person))}
              >
                <Portrait person={person} />
                <strong>{person.name}</strong>
                <small>
                  {editing
                    ? "编辑"
                    : person.id === "main"
                      ? "同步 Emby"
                      : current === person.id
                        ? "当前成员"
                        : ""}
                </small>
              </button>
            ))}
            {items && items.length < 8 && (editing || items.length === 1) && (
              <button
                className="member"
                onClick={() =>
                  setDraft({
                    name: "",
                    avatar: Math.max(
                      0,
                      faces.findIndex((_, i) => !items.some((m) => m.avatar === i)),
                    ),
                  })
                }
              >
                <span className="add-face" aria-hidden="true">
                  +
                </span>
                <strong>添加成员</strong>
              </button>
            )}
          </div>
          {error && <p role="alert">{error}</p>}
          <footer>
            {items ? (
              <button className="fullscreen-button" onClick={() => setEditing(!editing)}>
                {editing ? "完成" : "编辑成员"}
              </button>
            ) : error ? (
              <button
                onClick={() => {
                  setError("");
                  setReload(reload + 1);
                }}
              >
                重试
              </button>
            ) : (
              <span>正在读取档案…</span>
            )}
            <button onClick={() => logout().catch(() => setError("退出失败，请重试"))}>退出账号</button>
          </footer>
        </section>
      )}
    </main>
  );
}
