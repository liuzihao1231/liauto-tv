import processorURL from "./pcm.worklet.js?url&no-inline";

const modules = new WeakMap();

export async function createBufferedAudio(player) {
  const context = player.getAudioOutputNode().context;
  if (!context.audioWorklet || !player.VideoRenderThread?.setMasterTime) return null;
  if (!modules.has(context)) {
    const pending = context.audioWorklet.addModule(processorURL).catch(error => {
      modules.delete(context);
      throw error;
    });
    modules.set(context, pending);
  }
  await modules.get(context);
  return new BufferedAudio(player, context);
}

// Adapter for the libmedia 1.3 PCM source lifecycle. All positions are media
// milliseconds, except the AudioContext timestamps which are in seconds.
class BufferedAudio {
  constructor(player, context) {
    this.player = player;
    this.context = context;
    this.epoch = 0;
    this.position = Number(player.getMinStartPTS());
    this.node = new AudioWorkletNode(context, "liauto-buffered-pcm", {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [player.playChannels],
    });
    this.node.port.onmessage = ({ data }) => this.receive(data);
    this.node.onprocessorerror = () => player.onError(new Error("音频输出中断，请重新打开影片"));
    this.node.connect(player.getAudioOutputNode());
  }

  receive(data) {
    if (data.type === "drained") return this.resolveFlush?.();
    if (this.stopped || this.seeking || data.epoch !== this.epoch) return;
    if (data.type === "ended") {
      this.ended = true;
      this.waiting = false;
      this.player.onAudioEnded();
      return;
    }
    if (data.type !== "clock" || this.paused || this.interrupted) return;
    if (this.started && !this.waiting && data.waiting) this.player.onAudioStutter();
    this.waiting = data.waiting;
    if (!this.waiting && !this.started) {
      this.started = true;
      this.player.onFirstAudioRendered();
    }

    // Account for the output device's queue and for delayed main-thread delivery.
    const ctx = this.context;
    const output = ctx.getOutputTimestamp?.();
    const audible = output?.contextTime > 0
      ? output.contextTime + (performance.now() - output.performanceTime) / 1000
      : ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
    const elapsed = Math.min(ctx.currentTime, audible) - data.at;
    if (elapsed > 0.15 && !this.waiting) return;
    // Reserve one display refresh for the Canvas draw. During an underrun
    // hold the render timer behind the last sound until the next heartbeat.
    const delta = this.waiting ? -0.08 : Math.max(-0.5, elapsed) + 1 / 60;
    this.position = Math.max(0, Math.round(data.position + delta * data.rate * 1000));
    this.player.VideoRenderThread?.setMasterTime(this.player.taskId, BigInt(this.position));
  }

  send(type, port) {
    this.node.port.postMessage({
      type, port, epoch: this.epoch, position: this.position, rate: this.player.getPlaybackRate(),
    }, port ? [port] : []);
  }

  async request(type, params) {
    if (type === "stop") {
      this.stopped = true;
      this.resolveFlush?.();
    } else if (type === "pause") this.paused = true;
    else if (type === "unpause") this.paused = false;
    else if (type === "restart" && this.seeking) return;
    this.send(type, params?.port);
  }

  async flush() {
    this.seeking = true;
    this.epoch++;
    await new Promise(resolve => {
      this.resolveFlush = resolve;
      this.send("flush");
    });
    this.resolveFlush = null;
  }

  reset(position, restart) {
    this.position = Math.max(Number(position), Number(this.player.getMinStartPTS()));
    this.seeking = this.ended = false;
    this.waiting = true;
    if (restart) this.paused = false;
    this.send(restart ? "restart" : "seek");
  }

  disconnect() {
    this.node.disconnect();
    this.node.port.close();
  }
}
