export type NativeVideoKind = "camera" | "screen";
export type CfvfPixelFormat = "rgba8888" | "i420";

export interface DecodedCfvfFrame {
  kind: NativeVideoKind;
  format: CfvfPixelFormat;
  identity: string;
  width: number;
  height: number;
  rgba?: Uint8ClampedArray<ArrayBuffer>;
  yuv?: Uint8Array<ArrayBuffer>;
}

export const CFVF_HEADER_LEN = 12;
export const CFVF_FORMAT_RGBA8888 = 0;
export const CFVF_FORMAT_I420 = 1;
export const CFVF_MAX_WIDTH = 1920;
export const CFVF_MAX_HEIGHT = 1080;
export const CFVF_MAX_IDENTITY_LEN = 256;

const textDecoder = new TextDecoder();

function toUint8Array(raw: ArrayBuffer | Uint8Array | number[]): Uint8Array | null {
  if (raw instanceof Uint8Array) {
    return raw;
  }
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw);
  }
  if (Array.isArray(raw)) {
    return Uint8Array.from(raw);
  }
  return null;
}

export function decodeCfvfFrame(raw: ArrayBuffer | Uint8Array | number[]): DecodedCfvfFrame | null {
  const bytes = toUint8Array(raw);
  if (!bytes || bytes.byteLength < CFVF_HEADER_LEN) {
    return null;
  }
  // Magic "CFVF"
  if (bytes[0] !== 0x43 || bytes[1] !== 0x46 || bytes[2] !== 0x56 || bytes[3] !== 0x46) {
    return null;
  }
  const kindByte = bytes[4];
  const kind: NativeVideoKind | null =
    kindByte === 0 ? "camera" : kindByte === 1 ? "screen" : null;
  if (!kind) {
    return null;
  }
  const formatByte = bytes[5];
  if (formatByte !== CFVF_FORMAT_RGBA8888 && formatByte !== CFVF_FORMAT_I420) {
    return null;
  }
  const idLen = bytes[6] | (bytes[7] << 8);
  if (idLen < 1 || idLen > CFVF_MAX_IDENTITY_LEN) {
    return null;
  }
  const width = bytes[8] | (bytes[9] << 8);
  const height = bytes[10] | (bytes[11] << 8);
  if (
    width < 2 ||
    height < 2 ||
    width > CFVF_MAX_WIDTH ||
    height > CFVF_MAX_HEIGHT ||
    (width & 1) !== 0 ||
    (height & 1) !== 0
  ) {
    return null;
  }
  const pixelStart = CFVF_HEADER_LEN + idLen;
  const pixelLen =
    formatByte === CFVF_FORMAT_RGBA8888 ? width * height * 4 : (width * height * 3) / 2;
  const expectedLen = pixelStart + pixelLen;
  if (bytes.byteLength !== expectedLen) {
    return null;
  }
  const identity = textDecoder.decode(bytes.subarray(CFVF_HEADER_LEN, pixelStart));
  if (formatByte === CFVF_FORMAT_I420) {
    const yuv = bytes.slice(pixelStart, expectedLen) as Uint8Array<ArrayBuffer>;
    return { kind, format: "i420", identity, width, height, yuv };
  }
  // Copy into a tightly-sized backing buffer so `new ImageData(rgba, w, h)` never throws IndexSizeError.
  const rgba = new Uint8ClampedArray(bytes.slice(pixelStart, expectedLen));
  return { kind, format: "rgba8888", identity, width, height, rgba };
}

/**
 * Software BT.709 I420 -> RGBA8888 fallback for environments without WebGL2.
 */
export function i420ToRgba(
  yuv: Uint8Array,
  width: number,
  height: number,
): Uint8ClampedArray<ArrayBuffer> {
  const w = width & ~1;
  const h = height & ~1;
  const out = new Uint8ClampedArray(w * h * 4);
  if (w < 2 || h < 2) return out;
  const yLen = w * h;
  const cw = w >> 1;
  const ch = h >> 1;
  const uvLen = cw * ch;
  if (yuv.byteLength !== yLen + uvLen * 2) return out;
  const uOff = yLen;
  const vOff = yLen + uvLen;

  const clampByte = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
  for (let row = 0; row < h; row += 1) {
    const yRow = row * w;
    const uvRow = (row >> 1) * cw;
    for (let col = 0; col < w; col += 1) {
      const y = yuv[yRow + col] - 16;
      const uvIdx = uvRow + (col >> 1);
      const u = yuv[uOff + uvIdx] - 128;
      const v = yuv[vOff + uvIdx] - 128;
      const c = 1.16438356 * y;
      const o = (yRow + col) * 4;
      out[o] = clampByte(Math.round(c + 1.79274107 * v));
      out[o + 1] = clampByte(Math.round(c - 0.21324861 * u - 0.53290933 * v));
      out[o + 2] = clampByte(Math.round(c + 2.11240179 * u));
      out[o + 3] = 255;
    }
  }
  return out;
}

export function computeEvenScaledDimensions(
  srcW: number,
  srcH: number,
  maxW: number,
  maxH: number,
): { width: number; height: number } {
  const safeMaxW = Math.max(2, maxW & ~1);
  const safeMaxH = Math.max(2, maxH & ~1);
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW < 2 || srcH < 2) {
    return { width: safeMaxW, height: safeMaxH };
  }
  const scale = Math.min(1, safeMaxW / srcW, safeMaxH / srcH);
  const width = Math.max(2, Math.min(safeMaxW, Math.floor(srcW * scale) & ~1));
  const height = Math.max(2, Math.min(safeMaxH, Math.floor(srcH * scale) & ~1));
  return { width, height };
}

export interface NativeVideoFramePumpOptions {
  track: MediaStreamTrack;
  kind: NativeVideoKind;
  maxWidth: number;
  maxHeight: number;
  targetFps: number;
  pushFrame: (bytes: Uint8Array, width: number, height: number) => Promise<void>;
}

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

export class NativeVideoFramePump {
  private readonly opts: NativeVideoFramePumpOptions;
  private video: VideoWithRvfc | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private running = false;
  private inFlight = false;
  private lastPushMs = 0;
  private rvfcId: number | null = null;
  private timerId: ReturnType<typeof setInterval> | null = null;

  constructor(opts: NativeVideoFramePumpOptions) {
    this.opts = opts;
  }

  start(): void {
    if (this.running) return;
    if (typeof document === "undefined" || typeof MediaStream === "undefined") {
      return;
    }
    const video = document.createElement("video") as VideoWithRvfc;
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = new MediaStream([this.opts.track]);
    void video.play?.().catch(() => {});

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      video.srcObject = null;
      return;
    }

    this.video = video;
    this.canvas = canvas;
    this.ctx = ctx;
    this.running = true;

    const minIntervalMs = Math.max(16, Math.round(1000 / Math.max(1, this.opts.targetFps)));
    const tick = () => {
      if (!this.running || !this.video || !this.canvas || !this.ctx) return;
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      if (!this.inFlight && now - this.lastPushMs >= minIntervalMs) {
        if (
          this.video.readyState >= 2 &&
          this.video.videoWidth >= 2 &&
          this.video.videoHeight >= 2
        ) {
          const { width, height } = computeEvenScaledDimensions(
            this.video.videoWidth,
            this.video.videoHeight,
            this.opts.maxWidth,
            this.opts.maxHeight,
          );
          if (this.canvas.width !== width || this.canvas.height !== height) {
            this.canvas.width = width;
            this.canvas.height = height;
          }
          try {
            this.ctx.drawImage(this.video, 0, 0, width, height);
            const img = this.ctx.getImageData(0, 0, width, height);
            const bytes = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
            this.inFlight = true;
            this.lastPushMs = now;
            void this.opts
              .pushFrame(bytes, width, height)
              .catch(() => {})
              .finally(() => {
                this.inFlight = false;
              });
          } catch {
            this.inFlight = false;
          }
        }
      }
      if (this.running && typeof this.video?.requestVideoFrameCallback === "function") {
        this.rvfcId = this.video.requestVideoFrameCallback(tick);
      }
    };

    if (typeof video.requestVideoFrameCallback === "function") {
      this.rvfcId = video.requestVideoFrameCallback(tick);
    } else {
      this.timerId = setInterval(tick, minIntervalMs);
    }
  }

  stop(): void {
    this.running = false;
    if (this.rvfcId !== null && this.video?.cancelVideoFrameCallback) {
      try {
        this.video.cancelVideoFrameCallback(this.rvfcId);
      } catch {
        // ignore
      }
    }
    this.rvfcId = null;
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.video) {
      try {
        this.video.pause?.();
        this.video.srcObject = null;
      } catch {
        // ignore
      }
      this.video = null;
    }
    this.canvas = null;
    this.ctx = null;
    this.inFlight = false;
  }
}
