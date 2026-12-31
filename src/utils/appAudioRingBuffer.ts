/**
 * Binary `CFAP` PCM frame decoder & zero-allocation jitter ring buffer
 * for per-app game-audio loopback playback.
 *
 * Wire layout (12-byte little-endian header):
 *   [0..4]  magic = "CFAP" (0x50414643 LE)
 *   [4..8]  sampleRate (u32 LE)
 *   [8..10] channels (u16 LE)
 *   [10..12] sampleFormat (u16 LE: 1 = s16le, 2 = f32le)
 *   [12..]  interleaved PCM bytes
 */

export const APP_AUDIO_PCM_MAGIC = 0x50414643;
export const APP_AUDIO_PCM_HEADER_BYTES = 12;
export const APP_AUDIO_FMT_S16LE = 1;
export const APP_AUDIO_FMT_F32LE = 2;

export interface DecodedCfapFrame {
  sampleRate: number;
  channels: number;
  sampleFormat: number;
  frameCount: number;
  samples: Float32Array;
}

export function decodeCfapPcmFrame(raw: ArrayBuffer | Uint8Array): DecodedCfapFrame | null {
  const bytes =
    raw instanceof Uint8Array
      ? raw
      : raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : null;
  if (!bytes || bytes.byteLength < APP_AUDIO_PCM_HEADER_BYTES) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== APP_AUDIO_PCM_MAGIC) {
    return null;
  }

  const sampleRate = view.getUint32(4, true);
  if (sampleRate < 8000 || sampleRate > 192000) {
    return null;
  }

  const channels = view.getUint16(8, true);
  if (channels < 1 || channels > 8) {
    return null;
  }

  const sampleFormat = view.getUint16(10, true);
  const sampleWidth =
    sampleFormat === APP_AUDIO_FMT_S16LE
      ? 2
      : sampleFormat === APP_AUDIO_FMT_F32LE
        ? 4
        : 0;
  if (sampleWidth === 0) {
    return null;
  }

  const payloadBytes = bytes.byteLength - APP_AUDIO_PCM_HEADER_BYTES;
  const frameStride = channels * sampleWidth;
  if (payloadBytes % frameStride !== 0) {
    return null;
  }

  const frameCount = payloadBytes / frameStride;
  const samples = new Float32Array(frameCount * channels);
  if (sampleFormat === APP_AUDIO_FMT_S16LE) {
    for (let i = 0; i < samples.length; i++) {
      const s = view.getInt16(APP_AUDIO_PCM_HEADER_BYTES + i * 2, true);
      const norm = s < 0 ? s / 32768 : s / 32767;
      samples[i] = norm < -1 ? -1 : norm > 1 ? 1 : norm;
    }
  } else {
    for (let i = 0; i < samples.length; i++) {
      const s = view.getFloat32(APP_AUDIO_PCM_HEADER_BYTES + i * 4, true);
      samples[i] = Number.isFinite(s) ? (s < -1 ? -1 : s > 1 ? 1 : s) : 0;
    }
  }

  return { sampleRate, channels, sampleFormat, frameCount, samples };
}

export interface LoopbackJitterConfig {
  sampleRate?: number;
  prebufferMs?: number;
  rearmMs?: number;
  maxLeadMs?: number;
  capacityMs?: number;
}

/**
 * Zero-allocation mono circular jitter ring buffer for 48 kHz AudioWorklet playback.
 * Prebuffers 50 ms before playback, rearms after stall at 40 ms, caps latency at
 * 200 ms, and fades out smoothly on underrun to avoid clicks/pops.
 */
export class LoopbackJitterRingBuffer {
  readonly sampleRate: number;
  readonly capacity: number;
  readonly prebufferFrames: number;
  readonly rearmFrames: number;
  readonly maxLeadFrames: number;

  private readonly ring: Float32Array;
  private readIdx = 0;
  private writeIdx = 0;
  private available = 0;
  private started = false;
  private lastSample = 0;
  private _droppedFrames = 0;
  private _underruns = 0;

  constructor(config: LoopbackJitterConfig = {}) {
    const sr = config.sampleRate ?? 48_000;
    this.sampleRate = sr;
    const capacityMs = config.capacityMs ?? 350;
    const prebufferMs = config.prebufferMs ?? 50;
    const rearmMs = config.rearmMs ?? 40;
    const maxLeadMs = config.maxLeadMs ?? 200;

    this.capacity = Math.max(128, Math.round((sr * capacityMs) / 1000));
    this.prebufferFrames = Math.min(this.capacity, Math.round((sr * prebufferMs) / 1000));
    this.rearmFrames = Math.min(this.capacity, Math.round((sr * rearmMs) / 1000));
    this.maxLeadFrames = Math.min(this.capacity, Math.round((sr * maxLeadMs) / 1000));
    this.ring = new Float32Array(this.capacity);
  }

  get bufferedFrames(): number {
    return this.available;
  }

  get droppedFrames(): number {
    return this._droppedFrames;
  }

  get underruns(): number {
    return this._underruns;
  }

  get isPlaying(): boolean {
    return this.started;
  }

  reset(): void {
    this.readIdx = 0;
    this.writeIdx = 0;
    this.available = 0;
    this.started = false;
    this.lastSample = 0;
  }

  push(samples: Float32Array): void {
    const len = samples.length;
    if (len === 0) return;

    // Trim oldest samples if lead exceeds maxLeadFrames so latency stays bounded.
    const projected = this.available + len;
    if (projected > this.maxLeadFrames) {
      const drop = Math.min(this.available, projected - this.maxLeadFrames);
      if (drop > 0) {
        this.readIdx = (this.readIdx + drop) % this.capacity;
        this.available -= drop;
        this._droppedFrames += drop;
      }
    }

    // If single incoming burst still exceeds maxLeadFrames, keep the tail.
    let startOffset = 0;
    if (len > this.maxLeadFrames) {
      startOffset = len - this.maxLeadFrames;
      this._droppedFrames += startOffset;
    }

    for (let i = startOffset; i < len; i++) {
      const s = samples[i];
      this.ring[this.writeIdx] = Number.isFinite(s) ? s : 0;
      this.writeIdx = (this.writeIdx + 1) % this.capacity;
      if (this.available < this.capacity) {
        this.available += 1;
      } else {
        this.readIdx = (this.readIdx + 1) % this.capacity;
        this._droppedFrames += 1;
      }
    }

    if (!this.started && this.available >= this.prebufferFrames) {
      this.started = true;
    }
  }

  pull(out: Float32Array): number {
    const len = out.length;
    if (len === 0) return 0;

    if (!this.started) {
      if (this.available >= this.rearmFrames) {
        this.started = true;
      } else {
        out.fill(0);
        return 0;
      }
    }

    let readCount = 0;
    for (let i = 0; i < len; i++) {
      if (this.available > 0) {
        const s = this.ring[this.readIdx];
        this.readIdx = (this.readIdx + 1) % this.capacity;
        this.available -= 1;
        this.lastSample = s;
        out[i] = s;
        readCount += 1;
      } else {
        // Smooth linear fade-out on underrun to suppress pops/clicks.
        if (readCount === i && i === 0) {
          this._underruns += 1;
        } else if (this.available === 0 && i === readCount && readCount < len) {
          this._underruns += 1;
        }
        const remaining = len - i;
        const tail = this.lastSample;
        for (let j = 0; j < remaining; j++) {
          const factor = 1 - (j + 1) / remaining;
          const faded = tail * factor;
          out[i + j] = faded === 0 ? 0 : faded;
        }
        this.lastSample = 0;
        this.started = false;
        break;
      }
    }
    return readCount;
  }
}
