import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Events } from "@libmedia/avplayer";
import { CanvasPlayer } from "./CanvasPlayer";
import { formatTime } from "./formatTime";
import { stallMonitor, nextRecovery } from "./recovery";
import { playbackClock } from "./playbackClock";
import "./styles.css";
import { api, selectMember } from "./api";
import { CarLogin } from "./CarLogin";
import { Family } from "./Family";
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
  onRecover,
  rate,
  preLoadTime,
  autoStart,
  onStarted,
  onEnded,
  saveProgress,
  alignment,
  align,
}) {
  const containerRef = useRef(null);
  const playerRef = useRef(null);
  const rateRef = useRef(rate);
  const draggingRef = useRef(false);
  const readyRef = useRef(false);
  const startedRef = useRef(false);
  const startingRef = useRef(false);
  const [travel, setTravel] = useState(0);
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
    let recovering = false;
    let wantsPlayback = !!autoStart;
    let startup = performance.now();
    const stalled = stallMonitor();
    function recover() {
      if (disposed || recovering || stopped) return;
      recovering = true;
      const heard = player.outputClock?.position;
      const resume = startedRef.current && !jumping && Number.isFinite(heard) ? heard : lastTime;
      onRecover(Math.max(0, Math.round(resume)), wantsPlayback, startedRef.current);
    }
    function report(event) {
      if (stopped || !startedRef.current) return;
      if (saveProgress) {
        const duration = Math.round(Number(player.getDuration()));
        if (!(duration > 0)) return;
        const time = event === "start" || jumping ? lastTime : Number(player.currentTime);
        if (!Number.isFinite(time)) return;
        lastSent = Date.now();
        saveProgress({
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
      if (document.hidden && saveProgress) report("progress");
    };
    document.addEventListener("visibilitychange", saveHidden);
    setCurrentTime(saveProgress ? position : 0);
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
      if (disposed || recovering || stopped) return;
      const now = performance.now();
      const visible = !document.hidden && !audio?.interrupted;
      if (!visible) startup = now;
      if (visible && (!readyRef.current || startingRef.current || jumping) && now - startup > 30000)
        return recover();
      if (active && visible && !audio?.seeking && !audio?.paused && !audio?.ended) {
        const time = Number(player.currentTime);
        const remaining = Number(player.getDuration()) - time;
        if (stalled(now, remaining > 500 || !player.getDuration(), player.getStats(), time, !!audio?.waiting))
          return recover();
      } else stalled(now, false);
      if (saveProgress && active && !audio?.seeking) {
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

    // The renderer letterboxes inside the canvas. Shift only the rendered surface,
    // keeping both touch targets and the timeline outside the moving picture.
    let portraitRatio = 0;
    function measure() {
      if (!portraitRatio) return;
      const gap = (container.clientWidth - container.clientHeight * portraitRatio) / 2;
      setTravel(gap > 100 ? Math.round(gap - 82) : 0);
    }
    const observer = align && typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(container);
    async function boot() {
      player.on(Events.PROGRESS, (payload) => setMessage(`正在缓冲 ${payload?.progress ?? ""}`));
      player.on(Events.LOADED, () => setMessage(autoStart ? "正在接续播放…" : "已加载，点击画面开始播放"));
      player.on(Events.PLAYING, () => setMessage(""));
      player.on(Events.FIRST_VIDEO_RENDERED, () => setMessage(""));
      player.on(Events.TIME, (timestamp) => {
        if (
          disposed ||
          jumping ||
          draggingRef.current ||
          !startedRef.current ||
          (saveProgress && player.outputClock)
        )
          return;
        lastTime = Math.max(0, Number(timestamp));
        setCurrentTime(lastTime);
        onPosition.current = lastTime;
        if (playing && Date.now() - lastSent > 15000) report("progress");
      });
      player.on(Events.SEEKING, () => {
        jumping = true;
        startup = performance.now();
        sample(performance.now(), false);
        setSeeking(true);
      });
      player.on(Events.SEEKED, () => {
        jumping = false;
        setSeeking(false);
      });
      player.on(Events.ENDED, () => {
        if (disposed || stopped || recovering) return;
        lastTime = Number(player.getDuration()) || lastTime;
        report(saveProgress ? "ended" : "stop");
        stopped = true;
        playing = false;
        if (onEnded?.()) return;
        setMessage("播放完毕，点击重播");
      });
      player.on(Events.ERROR, recover);

      setMessage("正在加载视频");
      await player.load(mediaUrl, { ext: ext || "m3u8", isLive: false, maxProbeDuration: 6 });
      if (disposed) return;
      if (align) {
        const streams = player.getStreams();
        const track =
          streams.find((stream) => stream.id === player.getSelectedVideoStreamId()) ??
          streams.find((stream) => stream.codecparProxy?.width > 0);
        const width = track?.codecparProxy?.width,
          height = track?.codecparProxy?.height;
        if (width > 0 && height > width) portraitRatio = width / height;
        measure();
      }
      setDuration(Number(player.getDuration()));
      readyRef.current = true;
      if (autoStart) await toggle(true);
      else setMessage("已加载，点击画面开始播放");
    }

    boot().catch(recover);

    const onResize = () => {
      player.resize(container.clientWidth, container.clientHeight);
      measure();
    };
    async function toggle(automatic = false) {
      if (disposed || !readyRef.current || startingRef.current) return;

      startingRef.current = true;
      startup = performance.now();
      wantsPlayback = !!player.outputClock?.interrupted || !playing;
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
          const resumeAt = saveProgress ? Math.min(position, Math.max(0, duration - 500)) : position;
          if (resumeAt > 0 && (saveProgress || resumeAt < duration - 2000)) {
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
        if (disposed) return;
        if (error.name === "NotAllowedError" || player.isSuspended?.()) setMessage("点击画面继续播放");
        else recover();
      } finally {
        startingRef.current = false;
      }
    }
    const onClick = (event) => {
      if (!event.target.closest(".seek-controls, .align-picture")) void toggle();
    };
    window.addEventListener("resize", onResize);
    container.addEventListener("click", onClick);

    return () => {
      stop();
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", saveHidden);
      disposed = true;
      observer?.disconnect();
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
    onPosition.current = targetTime;
    setSeeking(true);
    try {
      await player.seek(BigInt(Math.round(targetTime)));
      if (playerRef.current === player) onPosition.current = targetTime;
    } catch (error) {
      setSeeking(false);
      setMessage(`跳转失败：${error.message}`);
    }
  }

  const displayedTime = draggingRef.current ? seekTime : currentTime;

  return (
    <div
      ref={containerRef}
      className={align ? "libmedia-player drama-player" : "libmedia-player"}
      style={align ? { "--picture-x": travel * alignment + "px" } : undefined}
    >
      {travel > 0 &&
        [-1, 1].map((direction) => {
          const active = alignment === direction;
          const label = direction < 0 ? "靠左" : "靠右";
          return (
            <button
              type="button"
              key={direction}
              className={"align-picture " + (direction < 0 ? "left" : "right")}
              aria-label={active ? "画面居中" : "画面" + label}
              aria-pressed={active}
              onClick={() => align(active ? 0 : direction)}
            >
              <svg
                aria-hidden="true"
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                {active ? (
                  <path d="M2 12h6l-4-4m4 4-4 4m18-4h-6l4-4m-4 4 4 4M12 4v16" />
                ) : (
                  <path
                    transform={direction > 0 ? "translate(24 0) scale(-1 1)" : ""}
                    d="M4 4v16m16-8H8m5-5-5 5 5 5"
                  />
                )}
              </svg>
              {active ? "居中" : label}
            </button>
          );
        })}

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

function Login({ onLogin, pairing, phoneOnly }) {
  const canScan = pairing && window.isSecureContext;
  const [scan, setScan] = useState(() => window.innerWidth >= 680);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const data = new FormData(event.currentTarget);
    try {
      await api("/api/login", {
        username: data.get("username"),
        password: data.get("password"),
        remember: data.has("remember"),
      });
      const session = await api("/api/session");
      if (!session.user) throw new Error("浏览器未保留登录信息，请允许本站使用 Cookie");
      onLogin(session);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  if (phoneOnly) return <CarLogin onLogin={onLogin} />;
  if (canScan && scan) return <CarLogin onLogin={onLogin} manual={() => setScan(false)} />;
  return (
    <main className="login-shell">
      <form className="login" method="post" onSubmit={submit}>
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
        <label className="remember-device">
          <input type="checkbox" name="remember" />
          <span>
            记住这台设备<small>90 天内免登录，仅在信任的设备上勾选</small>
          </span>
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>
          {busy ? "正在登录…" : "进入片库"}
        </button>
        {canScan && (
          <button type="button" className="login-switch" disabled={busy} onClick={() => setScan(true)}>
            微信扫码登录
          </button>
        )}
      </form>
    </main>
  );
}

function EpisodePicker({ current, dismiss, play }) {
  const active = useRef(null);
  useEffect(() => {
    active.current?.scrollIntoView({ block: "center" });
    active.current?.focus({ preventScroll: true });
    const escape = (event) => {
      if (event.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [current.id]);
  return (
    <div
      className="picker-shade"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
    >
      <section
        className="picker"
        role="dialog"
        aria-label={current.tencent ? "腾讯视频选集" : "短剧选集"}
        aria-modal="true"
      >
        <header>
          <strong>选集 · 共 {current.episodes.length} 集</strong>
          <button className="fullscreen-button" onClick={dismiss}>
            关闭
          </button>
        </header>
        <div className="episode-grid">
          {current.episodes.map((item, index) => {
            const selected = item.id === current.id;
            return (
              <button
                className="fullscreen-button"
                key={item.id}
                ref={selected ? active : null}
                aria-current={selected ? "true" : undefined}
                disabled={item.locked}
                onClick={() => {
                  dismiss();
                  if (!selected) play({ ...item, episodes: current.episodes, episodeIndex: index });
                }}
              >
                第 {item.number} 集{item.locked ? " · 锁定" : ""}
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function App() {
  const stageRef = useRef(null);
  const position = useRef(0);
  const serial = useRef(0);
  const lastSave = useRef(null);
  const [saveError, setSaveError] = useState(false);
  const [session, setSession] = useState(null);
  const [chosenMember, setMember] = useState(null);
  const member = session?.account || chosenMember;
  const [choosing, setChoosing] = useState(true);
  function choose(person) {
    if (member?.id !== person.id) lastSave.current = null;
    selectMember(person.id);
    setMember(person);
    setChoosing(false);
  }
  function clearMember() {
    selectMember("main");
    setMember(null);
    setChoosing(true);
    lastSave.current = null;
  }
  async function logout() {
    await api("/api/logout", {});
    clearMember();
    setSession((previous) => ({ enabled: true, pairing: previous?.pairing, phoneOnly: previous?.phoneOnly }));
  }

  const [selected, setSelected] = useState(null);
  const [playInfo, setPlayInfo] = useState(null);
  const [error, setError] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [picking, setPicking] = useState(false);
  const [alignment, align] = useState(0);
  const [rate, setRate] = useState(savedRate);
  const [bufferStatus, setBufferStatus] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [buffer] = useState(() =>
    episodeBuffer((episode) => api("/api/drama/" + episode.series + "/" + episode.id + "/prepare", {})),
  );
  function close() {
    setPicking(false);
    align(0);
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
      clearMember();
      close();
      setSession((previous) => ({
        enabled: true,
        pairing: previous?.pairing,
        phoneOnly: previous?.phoneOnly,
      }));
    };
    const fullscreen = () => setIsFullscreen(!!document.fullscreenElement);
    window.addEventListener("signedout", reset);
    document.addEventListener("fullscreenchange", fullscreen);
    return () => {
      window.removeEventListener("signedout", reset);
      document.removeEventListener("fullscreenchange", fullscreen);
    };
  }, []);
  // Also clear an idle library or a buffered player when the phone signs it out.
  useEffect(() => {
    if (!session?.phoneOnly || !session.account) return;
    let active = true,
      checking = false;
    async function check() {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      try {
        const current = await api("/api/session", undefined, { signal: AbortSignal.timeout?.(8000) });
        if (!active) return;
        if (!current.account) window.dispatchEvent(new Event("signedout"));
        else if (current.account.id !== session.account.id) location.reload();
      } catch {
        // A brief loss of connectivity must not interrupt offline playback.
      } finally {
        checking = false;
      }
    }
    const timer = setInterval(check, 4000);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [session]);
  async function prepare(video, mode = "auto", subtitle, autoStart = false, retry = {}) {
    const request = ++serial.current;
    const previous =
      retry.position ??
      (selected?.id === video.id
        ? position.current
        : video.drama || video.bili || video.platform
          ? video.position
          : null);
    setSaveError(false);
    setBufferStatus("");
    position.current = previous ?? 0;
    setSelected(video);
    setAttempt(retry.attempt || 0);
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
      const info = video.platform
        ? await api("/api/" + video.platform + "/prepare", {
            line: video.line,
            cid: video.cid,
            vid: video.vid,
            quality: mode === "auto" ? 0 : Number(mode),
          })
        : video.bili
          ? await api("/api/bili/prepare", {
              bvid: video.bvid,
              page: video.page,
              quality: mode === "auto" ? 80 : Number(mode),
              mp4Only: !!retry.mp4Only,
            })
          : video.drama
            ? await buffer.take(video)
            : video.local
              ? await api("/api/videos/" + video.id + "/prepare", {})
              : await api("/api/emby/prepare/" + video.id, { mode, subtitle });
      if (request !== serial.current) return;
      position.current = previous ?? info.position ?? 0;
      setPlayInfo({ ...info, position: position.current, autoStart, request });
    } catch (err) {
      if (request !== serial.current) return;
      if (retry.attempt && retry.attempt < 3 && ![401, 403, 404, 409, 422].includes(err.status)) {
        await new Promise((resolve) => setTimeout(resolve, retry.attempt * 1000));
        if (request === serial.current)
          void prepare(video, mode, subtitle, autoStart, {
            ...retry,
            attempt: retry.attempt + 1,
            mp4Only: true,
          });
      } else setError(err.message);
    }
  }
  function recover(time, resume, started) {
    if (serial.current !== playInfo.request) return;
    const retry = nextRecovery(attempt, playInfo.ext, started);
    if (!retry) {
      serial.current++;
      setPlayInfo(null);
      setError("自动恢复未成功，已保留播放位置。请检查网络后重试。");
      return;
    }
    void prepare(
      selected,
      selected.bili || selected.platform ? playInfo.quality : playInfo.mode,
      playInfo.subtitle,
      resume,
      {
        ...retry,
        position: time,
      },
    );
  }
  function switchEpisode(step) {
    const episode = neighbor(selected, step);
    if (!episode || (playInfo && playInfo.request !== serial.current)) return false;
    void prepare(episode, "auto", undefined, true);
    return true;
  }
  if (!session)
    return (
      <main className="login-shell">
        {error ? (
          <div className="login">
            <p role="alert">{error}</p>
            <button className="primary" onClick={() => window.location.reload()}>
              重新连接
            </button>
          </div>
        ) : (
          "正在连接片库…"
        )}
      </main>
    );
  if (session.enabled && !session.user)
    return <Login onLogin={setSession} pairing={session.pairing} phoneOnly={session.phoneOnly} />;
  if (session.family && !session.account && choosing)
    return <Family current={member?.id} choose={choose} logout={logout} />;
  const personalEmby = !!playInfo?.playId && member && member.id !== "main";
  function saveProgress(progress) {
    const path = selected.platform
      ? "/api/" + selected.platform + "/play/" + playInfo.txId + "/progress"
      : selected.bili
        ? "/api/bili/play/" + playInfo.biliId + "/progress"
        : selected.drama
          ? "/api/drama/" + selected.series + "/" + selected.id + "/progress"
          : "/api/emby/play/" + playInfo.playId + "/report";
    const body =
      selected.drama || selected.bili || selected.platform
        ? progress
        : { ...progress, event: progress.ended ? "stop" : "progress" };
    const saved = api(path, body, { keepalive: true }).then(
      () => true,
      () => false,
    );
    lastSave.current = saved;
    saved.then((ok) => {
      if (lastSave.current === saved && serial.current === playInfo.request) setSaveError(!ok);
    });
  }
  return (
    <>
      <div hidden={!!selected}>
        <Library
          session={session}
          revision={revision}
          lastSave={lastSave}
          select={prepare}
          logout={logout}
          member={member}
          switchMember={() => {
            setChoosing(true);
            setSaveError(false);
            buffer.clear();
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
              {(saveError || bufferStatus) && (
                <small role="status">{saveError ? "进度保存失败，请检查网络" : bufferStatus}</small>
              )}
            </div>
            <div className="playback-controls">
              {selected.platform === "tencent" && (playInfo || error) && (
                <button
                  className="fullscreen-button"
                  onClick={() => prepare({ ...selected, line: selected.line === "lx" ? "direct" : "lx" })}
                >
                  {selected.line === "lx" ? "切回腾讯" : "切换 LX"}
                </button>
              )}
              {selected.platform && playInfo?.qualities && (
                <select
                  aria-label={selected.platform === "iqiyi" ? "爱奇艺清晰度" : "腾讯视频清晰度"}
                  value={playInfo.quality}
                  onChange={(e) => prepare(selected, e.target.value)}
                >
                  {playInfo.qualities.map((q) => (
                    <option value={q.id} key={q.id}>
                      {playInfo.ext === "mp4" ? "MP4" : "HLS"} · {q.name}
                    </option>
                  ))}
                </select>
              )}
              {selected.bili && playInfo?.parts?.length > 1 && (
                <select
                  className="bili-parts"
                  aria-label="分 P"
                  value={selected.page}
                  onChange={(e) => {
                    const page = Number(e.target.value);
                    prepare(
                      { ...selected, page, id: selected.bvid + "-" + page, position: null },
                      playInfo.quality,
                    );
                  }}
                >
                  {playInfo.parts.map((p) => (
                    <option key={p.page} value={p.page}>
                      P{p.page} · {p.name}
                    </option>
                  ))}
                </select>
              )}
              {selected.bili && playInfo?.qualities && (
                <select
                  aria-label="B 站清晰度"
                  value={playInfo.quality}
                  onChange={(e) => {
                    const value = e.target.value;
                    prepare(
                      selected,
                      value === "auto" || value === "mp4" ? "auto" : value,
                      undefined,
                      false,
                      { mp4Only: value === "mp4" || (value !== "auto" && playInfo.ext === "mp4") },
                    );
                  }}
                >
                  {playInfo.qualities.map((q) => (
                    <option key={q.id} value={q.id}>
                      {playInfo.ext === "mpd" ? "DASH" : "MP4"} · {q.name}
                    </option>
                  ))}
                  {playInfo.ext === "mpd" ? (
                    <option value="mp4">切换到 MP4</option>
                  ) : (
                    <option value="auto">重试 DASH</option>
                  )}
                </select>
              )}
              {(selected.drama || selected.bili || selected.platform) && (
                <select
                  aria-label={
                    selected.platform === "iqiyi"
                      ? "爱奇艺倍速"
                      : selected.platform
                        ? "腾讯视频倍速"
                        : selected.bili
                          ? "B 站倍速"
                          : "短剧倍速"
                  }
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
              {(selected.drama || (selected.platform && selected.episodes?.length > 1)) && (
                <button
                  className="fullscreen-button"
                  disabled={!selected.episodes}
                  onClick={() => setPicking(true)}
                  aria-haspopup="dialog"
                >
                  选集
                </button>
              )}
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
              {!selected.platform && !selected.bili && !selected.local && !selected.drama && (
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
                onRecover={recover}
                alignment={alignment}
                align={selected.drama ? align : undefined}
                rate={selected.drama || selected.bili || selected.platform ? rate : 1}
                preLoadTime={selected.drama ? 60 : 40}
                autoStart={playInfo.autoStart}
                saveProgress={
                  selected.drama || selected.bili || selected.platform || personalEmby
                    ? saveProgress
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
                {error ||
                  (attempt
                    ? "正在恢复播放（" + attempt + "/3）…"
                    : selected.drama
                      ? "正在准备短剧，首次播放需要转码…"
                      : selected.line === "lx"
                        ? "LX 正在获取公开片源，请稍候…"
                        : "正在加载视频…")}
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
          {picking && selected.episodes && (
            <EpisodePicker
              current={selected}
              dismiss={() => setPicking(false)}
              play={(episode) => prepare(episode, "auto", undefined, true)}
            />
          )}
        </section>
      )}
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
