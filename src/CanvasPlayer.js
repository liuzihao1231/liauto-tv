import AVPlayer from "@libmedia/avplayer";
import { createBufferedAudio } from "./bufferedAudio";

export class CanvasPlayer extends AVPlayer {
  constructor(options) {
    // Use the passive source until playUseDecoder installs our worklet. The
    // built-in Web Audio scheduler remains available on older browsers.
    super({ ...options, enableAudioWorklet: false, checkUseMES: () => false });
  }

  // libmedia 1.3 can force MSE before consulting checkUseMES.
  async playUseMSE() {
    throw new Error("当前浏览器无法用 Canvas 播放此媒体");
  }

  play({ initialRate, ...options } = {}) {
    // Apply the saved tempo before the first PCM pull, including on auto-next.
    if (initialRate) this.playRate = initialRate;
    // Request media playback buffering while the user's tap is still active.
    if (options?.audio && !AVPlayer.audioContext && window.AudioContext) {
      try {
        AVPlayer.audioContext = new AudioContext({ latencyHint: "playback" });
      } catch {
        // Older browsers let libmedia create its default context.
      }
    }
    return super.play(options);
  }

  async playUseDecoder(options) {
    await super.playUseDecoder(options);
    if (!this.audioSourceNode || !this.videoDecoder2VideoRenderChannel) return;
    try {
      const source = await createBufferedAudio(this);
      if (!source) return;
      this.controller.setEnableAudioVideoSync(false);
      this.audioSourceNode = this.outputClock = source;
    } catch (error) {
      console.warn("使用兼容音频输出", error);
    }
  }

  // The decode worker runs ahead. Only the PCM consumer knows what was played.
  onMasterTimerUpdate(time) {
    if (!this.outputClock) super.onMasterTimerUpdate(time);
  }

  onAudioContextStateChange() {
    const audio = this.outputClock;
    if (!audio) return super.onAudioContextStateChange();
    // libmedia normally simulates audio progress when the OS takes audio
    // focus. Keep our actual PCM queue and freeze the Canvas instead.
    if (audio.stopped || audio.ended || audio.seeking || audio.paused || !audio.started) return;
    if (this.isSuspended() && !audio.interrupted) {
      audio.interrupted = true;
      this.VideoRenderThread.pause(this.taskId);
    } else if (!this.isSuspended() && audio.interrupted) {
      audio.interrupted = false;
      this.VideoRenderThread.unpause(this.taskId);
      this.VideoRenderThread.setMasterTime(this.taskId, BigInt(audio.position));
    }
  }

  get currentTime() {
    const audio = this.outputClock;
    return audio && !audio.ended ? BigInt(audio.position) : super.currentTime;
  }

  setPlaybackRate(rate) {
    super.setPlaybackRate(rate);
    this.outputClock?.send("rate");
  }

  async seek(position) {
    const audio = this.outputClock;
    if (!audio) return super.seek(position);
    if (audio.seeking || audio.stopped) return;
    if (audio.interrupted) await this.resume();
    if (this.isSuspended()) throw new Error("请先点击画面恢复声音");
    const restart = audio.ended;
    const running = !audio.paused && !restart;
    // Drain the outstanding pull first. A paused renderer can seek without
    // waiting for another pull; stale audio must never survive a seek.
    await audio.flush();
    if (audio.stopped) return;
    if (running) await AVPlayer.AudioRenderThread.pause(this.taskId);
    try {
      await super.seek(position);
    } finally {
      if (!audio.stopped) {
        if (running) await AVPlayer.AudioRenderThread.unpause(this.taskId);
        audio.reset(position, restart);
      }
    }
  }
}
