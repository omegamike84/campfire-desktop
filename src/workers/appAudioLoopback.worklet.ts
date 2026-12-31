// Minimal AudioWorkletGlobalScope declarations so `tsc --noEmit` passes without DOM lib conflict.
declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessorLike,
): void;

interface AudioWorkletPortLike {
  onmessage: ((ev: { data: WorkletInboundMessage }) => void) | null;
}

interface AudioWorkletProcessorLike {
  readonly port: AudioWorkletPortLike;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

declare class AudioWorkletProcessor implements AudioWorkletProcessorLike {
  readonly port: AudioWorkletPortLike;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

type WorkletInboundMessage =
  | { type: "pcm"; samples: Float32Array }
  | { type: "reset" };

const RING_CAPACITY = 16_800; // 350 ms @ 48 kHz
const PREBUFFER_FRAMES = 2_400; // 50 ms @ 48 kHz
const REARM_FRAMES = 1_920; // 40 ms @ 48 kHz
const MAX_LEAD_FRAMES = 9_600; // 200 ms @ 48 kHz

class CampfireAppAudioLoopbackProcessor extends AudioWorkletProcessor {
  private readonly ring = new Float32Array(RING_CAPACITY);
  private readIdx = 0;
  private writeIdx = 0;
  private available = 0;
  private started = false;
  private lastSample = 0;

  constructor() {
    super();
    void sampleRate;
    this.port.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg) return;
      if (msg.type === "reset") {
        this.reset();
        return;
      }
      if (msg.type === "pcm" && msg.samples instanceof Float32Array) {
        this.push(msg.samples);
      }
    };
  }

  private reset(): void {
    this.readIdx = 0;
    this.writeIdx = 0;
    this.available = 0;
    this.started = false;
    this.lastSample = 0;
  }

  private push(samples: Float32Array): void {
    const len = samples.length;
    if (len === 0) return;

    const projected = this.available + len;
    if (projected > MAX_LEAD_FRAMES) {
      const drop = Math.min(this.available, projected - MAX_LEAD_FRAMES);
      if (drop > 0) {
        this.readIdx = (this.readIdx + drop) % RING_CAPACITY;
        this.available -= drop;
      }
    }

    const startOffset = len > MAX_LEAD_FRAMES ? len - MAX_LEAD_FRAMES : 0;
    for (let i = startOffset; i < len; i++) {
      const s = samples[i];
      this.ring[this.writeIdx] = Number.isFinite(s) ? s : 0;
      this.writeIdx = (this.writeIdx + 1) % RING_CAPACITY;
      if (this.available < RING_CAPACITY) {
        this.available += 1;
      } else {
        this.readIdx = (this.readIdx + 1) % RING_CAPACITY;
      }
    }

    if (!this.started && this.available >= PREBUFFER_FRAMES) {
      this.started = true;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const ch0 = output[0];
    const len = ch0.length;

    if (!this.started) {
      if (this.available >= REARM_FRAMES) {
        this.started = true;
      } else {
        for (let c = 0; c < output.length; c++) {
          output[c].fill(0);
        }
        return true;
      }
    }

    for (let i = 0; i < len; i++) {
      if (this.available > 0) {
        const s = this.ring[this.readIdx];
        this.readIdx = (this.readIdx + 1) % RING_CAPACITY;
        this.available -= 1;
        this.lastSample = s;
        ch0[i] = s;
      } else {
        const remaining = len - i;
        const tail = this.lastSample;
        for (let j = 0; j < remaining; j++) {
          const faded = tail * (1 - (j + 1) / remaining);
          ch0[i + j] = faded === 0 ? 0 : faded;
        }
        this.lastSample = 0;
        this.started = false;
        break;
      }
    }

    for (let c = 1; c < output.length; c++) {
      output[c].set(ch0);
    }
    return true;
  }
}

registerProcessor("campfire-app-audio-loopback", CampfireAppAudioLoopbackProcessor);
