// libmedia 1.3 pullBuffer returns planar Float32 PCM. Keep the decoder port
// on the audio thread so a busy UI cannot interrupt refills.
const FRAMES = 4096;
// Limit decoded audio by wall time even at 2x. Only compressed video is
// prefetched, so this costs about 1.5 MiB at 48 kHz stereo.
const CAPACITY = Math.ceil(4 * sampleRate / FRAMES);
const START = Math.ceil(1.5 * sampleRate / FRAMES);
const RESUME = Math.ceil(2.5 * sampleRate / FRAMES);

class BufferedPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blocks = [];
    this.rate = 1;
    this.seq = 0;
    this.paused = true;
    this.port.onmessage = ({ data }) => this.command(data);
  }

  command({ type, port, rate, position, epoch }) {
    switch (type) {
      case "start":
        this.decoder = port;
        port.onmessage = ({ data }) => this.receive(data);
        this.paused = false;
        break;
      case "pause":
        this.paused = true;
        return;
      case "unpause":
        this.paused = false;
        this.refill();
        return;
      case "rate":
        this.rate = rate;
        return;
      case "flush":
        this.flushing = true;
        this.blocks.length = 0;
        if (!this.pending) this.port.postMessage({ type: "drained" });
        return;
      case "stop":
        this.stopped = true;
        this.decoder?.close();
        this.blocks.length = 0;
        return;
      case "restart":
        this.paused = false;
        break;
      case "seek":
        break;
      default:
        return;
    }
    this.epoch = epoch;
    this.position = position;
    this.rate = rate;
    this.offset = 0;
    this.blocks.length = 0;
    this.waiting = true;
    this.threshold = START;
    this.eof = this.ended = this.flushing = false;
    this.nextReport = 0;
    this.refill();
  }

  refill() {
    if (!this.decoder || this.pending || this.eof || this.flushing || this.stopped ||
        this.paused || this.blocks.length >= CAPACITY) return;
    const seq = ++this.seq;
    this.pending = { seq, rate: this.rate };
    this.decoder.postMessage({
      type: "request",
      data: { method: "pullBuffer", seq, params: { nbSamples: FRAMES } },
    });
  }

  receive({ type, data }) {
    if (type !== "reply" || data.seq !== this.pending?.seq || this.stopped) return;
    const block = this.pending;
    this.pending = null;
    if (this.flushing) {
      this.port.postMessage({ type: "drained" });
      return;
    }
    if (!(data.result instanceof ArrayBuffer) || !data.result.byteLength) {
      this.eof = true;
      return;
    }
    block.samples = new Float32Array(data.result);
    this.blocks.push(block);
    this.refill();
  }

  report(force = false) {
    if (!force && currentFrame < this.nextReport) return;
    this.nextReport = currentFrame + sampleRate / 16;
    this.port.postMessage({
      type: "clock", epoch: this.epoch, position: this.position, at: currentTime,
      waiting: this.waiting, rate: this.blocks[0]?.rate ?? this.rate,
    });
  }

  process(inputs, outputs) {
    if (this.stopped) return false;
    if (this.paused || this.flushing || this.ended) return true;
    if (!this.blocks.length && this.eof) {
      this.ended = true;
      this.port.postMessage({ type: "ended", epoch: this.epoch });
      return true;
    }
    const waiting = !this.blocks.length || (this.waiting && !this.eof && this.blocks.length < this.threshold);
    const changed = waiting !== this.waiting;
    this.waiting = waiting;
    if (!waiting) this.threshold = RESUME;
    this.report(changed);
    if (waiting) return true;

    const out = outputs[0];
    const block = this.blocks[0];
    const frames = Math.min(FRAMES, Math.floor(block.samples.length / out.length));
    const count = Math.min(out[0].length, frames - this.offset);
    for (let ch = 0; ch < out.length; ch++) {
      const start = ch * FRAMES + this.offset;
      out[ch].set(block.samples.subarray(start, start + count));
    }
    // Silence produced on an underrun never advances the media clock.
    this.position += count * block.rate * 1000 / sampleRate;
    this.offset += count;
    if (this.offset >= frames) {
      this.offset = 0;
      this.blocks.shift();
      this.refill();
    }
    return true;
  }
}
registerProcessor("liauto-buffered-pcm", BufferedPCM);
