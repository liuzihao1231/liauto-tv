import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Events } from "@libmedia/avplayer";
import { CanvasPlayer } from "./CanvasPlayer";
import { formatTime } from "./formatTime";
import { playbackClock } from "./playbackClock";
import "./styles.css";
import { api } from "./api";
import { Library, Brand } from "./Library";
import { episodeBuffer, neighbor } from "./episodes";

const rates = [1, 1.5, 2];
function savedRate() {
  try {
    const rate = Number(localStorage.getItem("dramaRate"));
    return rates.includes(rate) ? rate : 1;
  } catch {
    return 1;
  }
}

function LibmediaPlayer({
  src,
  ext,
  playId,
  position = 0,
  onPosition,
  rate,
  preLoadTime,
  autoStart,
  onStarted,
  onEnded,
  saveDrama,
}) {
  const containerRef = useRef(null);
  const playerRef = useRef(null);
  const rateRef = useRef(rate);
  const draggingRef = useRef(false);
  const readyRef = useRef(false);
  const startedRef = useRef(false);
  const startingRef = useRef(false);
  const [message, setMessage] = useState("正在准备播放");
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [seekTime, setSeekTime] = useState(0);
  const [seeking, setSeeking] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [interrupted, setInterrupted] = useState(false);

  useEffect(() => {
    rateRef.current = rate;
    if (startedRef.current) playerRef.current?.setPlaybackRate(rate);
  }, [rate]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !src) return;

    let disposed = false;
    let playing = false;
    let stopped = false;
    let lastTime = position;
    let lastSent = 0;
    let jumping = false;
    function report(event) {
      if (stopped || !startedRef.current) return;
      if (saveDrama) {
        const duration = Math.round(Number(player.getDuration()));
        if (!(duration > 0)) return;
        const time = event === "start" || jumping ? lastTime : Number(player.currentTime);
        if (!Number.isFinite(time)) return;
        lastSent = Date.now();
        saveDrama({
          position: Math.max(0, Math.min(duration, Math.round(time))),
          duration,
          ended: event === "ended",
        });
        return;
      }
      if (!playId) return;
      lastSent = Date.now();
      if (event === "stop") stopped = true;
      api(
        "/api/emby/play/" + playId + "/report",
        {
          position: lastTime,
          paused: !playing,
          event,
        },
        { keepalive: event === "stop" },
      ).catch(() => {});
    }
    const stop = () => report("stop");
    window.addEventListener("pagehide", stop);
    const saveHidden = () => {
      if (document.hidden && saveDrama) report("progress");
    };
    document.addEventListener("visibilitychange", saveHidden);
    setCurrentTime(saveDrama ? position : 0);
    setSeekTime(0);
    setDuration(0);
    setSeeking(false);
    setBuffering(false);
    setInterrupted(false);
    draggingRef.current = false;
    readyRef.current = false;
    startedRef.current = false;
    startingRef.current = false;
    const mediaUrl = new URL(src, window.location.href).href;
    const playOptions = { audio: true, video: true, subtitle: !playId, audioMasterForce: true };
    const player = new CanvasPlayer({
      container,
      wasmBaseUrl: "/libmedia",
      enableWebCodecs: true,
      enableHardware: true,
      enableWorker: typeof Worker !== "undefined",
      // Keep compressed packets in the car browser, including at 2x playback.
      // libmedia converts this target to packet counts for the actual streams.
      preLoadTime,
    });
    playerRef.current = player;

    const sample = playbackClock(player);
    const clock = setInterval(() => {
      const active = playing && !startingRef.current && !draggingRef.current && !jumping && !document.hidden;
      const audio = player.outputClock;
      if (saveDrama && active) {
        // A prebuffered short clip may emit very few decoder time events.
        if (audio && !audio.ended) {
          lastTime = audio.position;
          setCurrentTime(lastTime);
          onPosition.current = lastTime;
        }
        if (Date.now() - lastSent >= 5000) report("progress");
      }
      setInterrupted(!!audio?.interrupted);
      setBuffering(audio ? active && !!audio.waiting : sample(performance.now(), active));
    }, 100);

    async function boot() {
      player.on(Events.PROGRESS, (payload) => setMessage(`正在缓冲 ${payload?.progress ?? ""}`));
      player.on(Events.LOADED, () => setMessage(autoStart ? "正在接续播放…" : "已加载，点击画面开始播放"));
      player.on(Events.PLAYING, () => setMessage(""));
      player.on(Events.FIRST_VIDEO_RENDERED, () => setMessage(""));
      player.on(Events.TIME, (timestamp) => {
        if (disposed || draggingRef.current || !startedRef.current || (saveDrama && player.outputClock))
          return;
        lastTime = Math.max(0, Number(timestamp));
        setCurrentTime(lastTime);
        onPosition.current = lastTime;
        if (playing && Date.now() - lastSent > 15000) report("progress");
      });
      player.on(Events.SEEKING, () => {
        jumping = true;
        sample(performance.now(), false);
        setSeeking(true);
      });
      player.on(Events.SEEKED, () => {
        jumping = false;
        setSeeking(false);
      });
      player.on(Events.ENDED, () => {
        if (disposed || stopped) return;
        lastTime = Number(player.getDuration()) || lastTime;
        report(saveDrama ? "ended" : "stop");
        stopped = true;
        playing = false;
        if (onEnded?.()) return;
        setMessage("播放完毕，点击重播");
      });
      player.on(Events.ERROR, (error) => setMessage(`播放失败：${error?.message || error}`));

      setMessage("正在加载视频");
      await player.load(mediaUrl, { ext: ext || "m3u8", isLive: false, maxProbeDuration: 6 });
      if (disposed) return;
      setDuration(Number(player.getDuration()));
      readyRef.current = true;
      if (autoStart) await toggle(true);
      else setMessage("已加载，点击画面开始播放");
    }

    boot().catch((error) => {
      if (!disposed) setMessage(`播放失败：${error.message}`);
    });

    const onResize = () => player.resize(container.clientWidth, container.clientHeight);
    async function toggle(automatic = false) {
      if (disposed || !readyRef.current || startingRef.current) return;

      startingRef.current = true;
      try {
        if (player.outputClock?.interrupted) {
          await player.resume();
          return;
        } else if (stopped) {
          await player.seek(0n);
          await player.resume();
          stopped = false;
          playing = true;
          lastTime = 0;
          report("start");
        } else if (startedRef.current) {
          if (playing) await player.pause();
          else {
            // play() unpauses the pipeline. resume() only unlocks audio output.
            await player.play(playOptions);
            await player.resume();
          }
          playing = !playing;
          report("progress");
        } else {
          const initialRate = rateRef.current;
          await player.play({ ...playOptions, initialRate });
          if (disposed) return;
          const duration = Number(player.getDuration());
          const resumeAt = saveDrama ? Math.min(position, Math.max(0, duration - 500)) : position;
          if (resumeAt > 0 && (saveDrama || resumeAt < duration - 2000)) {
            await player.seek(BigInt(Math.round(resumeAt)));
          }
          await player.resume();
          if (disposed) return;
          playing = true;
          startedRef.current = true;
          if (rateRef.current !== initialRate) player.setPlaybackRate(rateRef.current);
          report("start");
          onStarted?.();
        }
        setMessage(playing ? "" : "已暂停，点击继续");
      } catch (error) {
        if (!disposed) setMessage(automatic ? "点击画面继续播放" : `播放失败：${error.message}`);
      } finally {
        startingRef.current = false;
      }
    }
    const onClick = (event) => {
      if (!event.target.closest(".seek-controls")) void toggle();
    };
    window.addEventListener("resize", onResize);
    container.addEventListener("click", onClick);

    return () => {
      stop();
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", saveHidden);
      disposed = true;
      clearInterval(clock);
      window.removeEventListener("resize", onResize);
      container.removeEventListener("click", onClick);
      readyRef.current = false;
      startedRef.current = false;
      startingRef.current = false;
      player.destroy();
      playerRef.current = null;
    };
  }, [src, ext, preLoadTime]);

  function previewSeek(event) {
    draggingRef.current = true;
    setSeekTime(Number(event.target.value));
  }

  async function commitSeek(event) {
    const player = playerRef.current;
    if (!player || !draggingRef.current) return;
    const targetTime = Number(event.currentTarget.value);
    draggingRef.current = false;
    setSeekTime(targetTime);
    setCurrentTime(targetTime);
    setSeeking(true);
    try {
      await player.seek(BigInt(Math.round(targetTime)));
    } catch (error) {
      setSeeking(false);
      setMessage(`跳转失败：${error.message}`);
    }
  }

  const displayedTime = draggingRef.current ? seekTime : currentTime;

  return (
    <div ref={containerRef} className="libmedia-player">
      {message || interrupted || buffering ? (
        <div className="player-message">
          {message || (interrupted ? "声音已中断，点击继续" : "正在缓冲…")}
        </div>
      ) : null}
      <div className="seek-controls" onClick={(event) => event.stopPropagation()}>
        <span>{formatTime(displayedTime)}</span>
        <input
          type="range"
          min="0"
          max={Math.max(duration, 1)}
          step="1000"
          value={Math.min(displayedTime, Math.max(duration, 1))}
          disabled={!duration || seeking}
          aria-label="播放进度"
          onChange={previewSeek}
          onPointerUp={commitSeek}
          onPointerCancel={commitSeek}
          onKeyUp={commitSeek}
        />
        <span>{formatTime(duration)}</span>
      </div>
    </div>
  );
}

function Login({ onLogin }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const data = new FormData(event.currentTarget);
    try {
      onLogin(await api("/api/login", Object.fromEntries(data)));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login-shell">
      <form className="login" onSubmit={submit}>
        <Brand />
        <h1>登录 Emby</h1>
        <p>使用你的媒体库账号，继续在这里观看。</p>
        <label>
          用户名
          <input name="username" required autoComplete="username" />
        </label>
        <label>
          密码
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>
          {busy ? "正在登录…" : "进入片库"}
        </button>
      </form>
    </main>
  );
}

function App() {
  const stageRef = useRef(null);
  const position = useRef(0);
  const serial = useRef(0);
  const lastSave = useRef(null);
  const [saveError, setSaveError] = useState(false);
  const [session, setSession] = useState(null);
  const [selected, setSelected] = useState(null);
  const [playInfo, setPlayInfo] = useState(null);
  const [error, setError] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [rate, setRate] = useState(savedRate);
  const [bufferStatus, setBufferStatus] = useState("");
  const [buffer] = useState(() =>
    episodeBuffer((episode) => api("/api/drama/" + episode.series + "/" + episode.id + "/prepare", {})),
  );
  function close() {
    serial.current++;
    buffer.clear();
    setBufferStatus("");
    setSelected(null);
    setPlayInfo(null);
    setError("");
    setRevision((value) => value + 1);
  }
  useEffect(() => {
    api("/api/session")
      .then(setSession)
      .catch(() => setError("播放器连接失败，请刷新重试"));
    const reset = () => {
      lastSave.current = null;
      close();
      setSession({ enabled: true });
    };
    const fullscreen = () => setIsFullscreen(!!document.fullscreenElement);
    window.addEventListener("signedout", reset);
    document.addEventListener("fullscreenchange", fullscreen);
    return () => {
      window.removeEventListener("signedout", reset);
      document.removeEventListener("fullscreenchange", fullscreen);
    };
  }, []);
  async function prepare(video, mode = "auto", subtitle, autoStart = false) {
    const request = ++serial.current;
    const previous = selected?.id === video.id ? position.current : video.drama ? video.position : null;
    setSaveError(false);
    setBufferStatus("");
    position.current = previous ?? 0;
    setSelected(video);
    setPlayInfo(null);
    setError("");
    try {
      if (video.drama && !video.episodes) {
        // Reload the current episode list and permissions, even after a fresh login.
        const { items } = await api("/api/drama/items?parent=" + encodeURIComponent(video.series));
        if (request !== serial.current) return;
        const index = items.findIndex((item) => item.id === video.id);
        if (index < 0 || items[index].locked) throw new Error("该集已下架或锁定，请重新选集");
        video = { ...items[index], episodes: items, episodeIndex: index };
        setSelected(video);
      }
      const info = video.drama
        ? await buffer.take(video)
        : video.local
          ? await api("/api/videos/" + video.id + "/prepare", {})
          : await api("/api/emby/prepare/" + video.id, { mode, subtitle });
      if (request !== serial.current) return;
      position.current = previous ?? info.position ?? 0;
      setPlayInfo({ ...info, position: position.current, autoStart, request });
    } catch (err) {
      if (request === serial.current) setError(err.message);
    }
  }
  function switchEpisode(step) {
    const episode = neighbor(selected, step);
    if (!episode || (playInfo && playInfo.request !== serial.current)) return false;
    void prepare(episode, "auto", undefined, true);
    return true;
  }
  if (!session) return <main className="login-shell">{error || "正在连接片库…"}</main>;
  if (session.enabled && !session.user) return <Login onLogin={setSession} />;
  return (
    <>
      <div hidden={!!selected}>
        <Library
          session={session}
          revision={revision}
          lastSave={lastSave}
          select={prepare}
          logout={async () => {
            await api("/api/logout", {});
            lastSave.current = null;
            setSession({ enabled: true });
          }}
        />
      </div>
      {selected && (
        <section ref={stageRef} className="stage">
          <header className="stage-toolbar">
            <button className="fullscreen-button" onClick={close}>
              返回片库
            </button>
            <div className="now-playing">
              <strong>{selected.name}</strong>
              {selected.drama && (saveError || bufferStatus) && (
                <small role="status">{saveError ? "进度保存失败，请检查网络" : bufferStatus}</small>
              )}
            </div>
            <div className="playback-controls">
              {selected.drama && (
                <select
                  aria-label="短剧倍速"
                  value={rate}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    setRate(value);
                    try {
                      localStorage.setItem("dramaRate", String(value));
                    } catch {
                      /* Storage may be disabled. */
                    }
                  }}
                >
                  {rates.map((value) => (
                    <option key={value} value={value}>
                      {value}×
                    </option>
                  ))}
                </select>
              )}
              {selected.drama &&
                [-1, 1].map((step) => {
                  return (
                    <button
                      key={step}
                      disabled={!neighbor(selected, step)}
                      className="fullscreen-button"
                      onClick={() => switchEpisode(step)}
                    >
                      {step < 0 ? "上一集" : "下一集"}
                    </button>
                  );
                })}
              {playInfo?.subtitles && (
                <select
                  aria-label="字幕"
                  disabled={!playInfo.subtitles.length}
                  value={playInfo.subtitle}
                  onChange={(e) => prepare(selected, "hls", Number(e.target.value))}
                >
                  <option value={-1}>{playInfo.subtitles.length ? "字幕关" : "无字幕"}</option>
                  {playInfo.subtitles.map((t) => (
                    <option key={t.index} value={t.index}>
                      字幕 · {t.label}
                    </option>
                  ))}
                </select>
              )}
              {!selected.local && !selected.drama && (
                <select
                  aria-label="播放方式"
                  value={playInfo?.mode || "auto"}
                  onChange={(e) =>
                    prepare(selected, e.target.value, e.target.value === "direct" ? -1 : playInfo?.subtitle)
                  }
                >
                  <option value="auto">自动选择</option>
                  <option value="direct">原画直放</option>
                  <option value="hls">流畅转码</option>
                </select>
              )}
              <button
                className="fullscreen-button"
                onClick={() =>
                  document.fullscreenElement
                    ? document.exitFullscreen()
                    : stageRef.current.requestFullscreen()
                }
              >
                {isFullscreen ? "退出全屏" : "全屏"}
              </button>
            </div>
          </header>
          <div className="player-panel">
            {playInfo ? (
              <LibmediaPlayer
                key={playInfo.libmediaUrl}
                src={playInfo.libmediaUrl}
                ext={playInfo.ext}
                playId={playInfo.playId}
                position={playInfo.position}
                onPosition={position}
                rate={selected.drama ? rate : 1}
                preLoadTime={selected.drama ? 60 : 40}
                autoStart={playInfo.autoStart}
                saveDrama={
                  selected.drama
                    ? (progress) => {
                        const path = "/api/drama/" + selected.series + "/" + selected.id + "/progress";
                        const saved = api(path, progress, { keepalive: true }).then(
                          () => true,
                          () => false,
                        );
                        lastSave.current = saved;
                        saved.then((ok) => {
                          if (lastSave.current === saved && serial.current === playInfo.request)
                            setSaveError(!ok);
                        });
                      }
                    : undefined
                }
                onStarted={
                  selected.drama
                    ? () => {
                        if (serial.current === playInfo.request) {
                          buffer.prefetch(neighbor(selected, 1), setBufferStatus);
                        }
                      }
                    : undefined
                }
                onEnded={selected.drama ? () => switchEpisode(1) : undefined}
              />
            ) : (
              <div className="empty-state">
                {error || (selected.drama ? "正在准备短剧，首次播放需要转码…" : "正在加载视频…")}
                {error && (
                  <button
                    className="fullscreen-button"
                    onClick={() => prepare(selected, "auto", undefined, selected.drama)}
                  >
                    重试
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      )}
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
