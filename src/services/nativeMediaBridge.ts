import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { INITIAL_MEDIA_STATE, type AudioProfile, type InputMode, type MediaState } from "../types.ts";
import { decodeCfapPcmFrame } from "../utils/appAudioRingBuffer.ts";
import {
  validateSframeMek,
  type MediaConnectParams,
  type MediaDeviceListDto,
  type MediaTransport,
  type ScreenShareOptions,
} from "./mediaTransport.ts";

export interface NativeMediaCapabilitiesDto {
  native_livekit_available: boolean;
  native_livekit_path: string | null;
  native_livekit_error: string | null;
  app_audio_loopback_supported: boolean;
  app_audio_backend: string;
  capture_backend: string;
  platform: string;
  preferred_video_codec?: string;
  available_video_codecs?: string[];
  capture_diagnostics?: string[];
}

export interface AudioAppDto {
  id: string;
  name: string;
  pid: number | null;
  binary: string | null;
}

export interface CaptureSourceDto {
  id: string;
  kind: string;
  name: string;
  width: number | null;
  height: number | null;
  is_primary: boolean;
}

export interface NativeConnectResultDto {
  connected: boolean;
  e2ee_enabled: boolean;
  backend: string;
  session_id: string;
  error: string | null;
}

export interface AppAudioPcmPayload {
  target_id: string;
  sample_rate: number;
  channels: number;
  pcm_s16le_b64: string;
}

export type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export type ListenFn = <T>(
  event: string,
  handler: (ev: { payload: T }) => void,
) => Promise<() => void>;

export interface LoopbackAudioBuffer {
  copyToChannel?(source: Float32Array, channelNumber: number): void;
  getChannelData?(channel: number): Float32Array;
}

export interface LoopbackBufferSourceNode {
  buffer: LoopbackAudioBuffer | null;
  connect(dest: unknown): void;
  disconnect(): void;
  start(when?: number): void;
  stop?(): void;
  onended?: (() => void) | null;
}

export interface LoopbackAudioDestinationNode {
  stream: { getAudioTracks(): MediaStreamTrack[] };
  disconnect?(): void;
}

export interface NativeAudioEngineStatusDto {
  ready_for_calls: boolean;
  sframe_supported: boolean;
  video_supported?: boolean;
  native_screen_capture_supported?: boolean;
  hardware_video_encoders?: string[];
  direct_ptt_gate: boolean;
  dsp_supported: boolean;
  transport_backend: string;
  audio_backend: string;
  detected_libraries: string[];
  notes: string[];
}

export interface NativeAudioDeviceDto {
  id: string;
  label: string;
  is_default: boolean;
}

export interface NativeAudioDeviceListDto {
  inputs: NativeAudioDeviceDto[];
  outputs: NativeAudioDeviceDto[];
}

export interface NativeAudioParticipantDto {
  identity: string;
  name: string;
  is_local: boolean;
  muted: boolean;
  speaking: boolean;
  has_video: boolean;
  has_screen_share: boolean;
}

export type NativeAudioEventDto =
  | { type: "participant_snapshot"; participants: NativeAudioParticipantDto[] }
  | { type: "active_speakers"; identities: string[] }
  | { type: "e2ee_state"; participant_identity: string; state: string }
  | { type: "mic_state"; enabled: boolean; speaking: boolean }
  | { type: "reconnecting" }
  | { type: "reconnected" }
  | { type: "disconnected"; reason: string }
  | { type: "warning"; message: string }
  | { type: "error"; message: string };

export interface NativeIceServerDto {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface NativeAudioConnectParams {
  livekit_url: string;
  token: string;
  mek_b64: string;
  server_url?: string;
  start_mic_enabled?: boolean;
  ptt_mode?: boolean;
  ptt_release_delay_ms?: number;
  input_device?: string;
  output_device?: string;
  echo_cancellation?: boolean;
  noise_suppression?: boolean;
  auto_gain_control?: boolean;
  relay_only?: boolean;
  relay_ice_servers?: NativeIceServerDto[];
  audio_profile?: AudioProfile;
}

export interface NativeAudioConnectResultDto {
  connected: boolean;
  e2ee_enabled: boolean;
  mic_enabled: boolean;
  local_identity: string;
  local_name: string;
  backend: string;
  session_id: string;
  warnings: string[];
}

export function getNativeAudioEngineStatus(
  invokeFn: InvokeFn = invoke,
): Promise<NativeAudioEngineStatusDto> {
  return invokeFn<NativeAudioEngineStatusDto>("media_native_audio_status");
}

export function listNativeAudioDevices(
  invokeFn: InvokeFn = invoke,
): Promise<NativeAudioDeviceListDto> {
  return invokeFn<NativeAudioDeviceListDto>("media_native_audio_list_devices");
}

export function configureNativeAudioPtt(
  pttMode: boolean,
  releaseDelayMs: number,
  invokeFn: InvokeFn = invoke,
): Promise<void> {
  return invokeFn<void>("media_native_audio_configure_ptt", {
    pttMode,
    releaseDelayMs,
  });
}

export function setNativeAudioMic(
  enabled: boolean,
  invokeFn: InvokeFn = invoke,
): Promise<void> {
  return invokeFn<void>("media_native_audio_set_mic", { enabled });
}

export function setNativeAudioDeafened(
  deafened: boolean,
  invokeFn: InvokeFn = invoke,
): Promise<void> {
  return invokeFn<void>("media_native_audio_set_deafened", { deafened });
}

export function setNativeAudioParticipantGain(
  participantId: string,
  gain: number,
  muted: boolean,
  invokeFn: InvokeFn = invoke,
): Promise<void> {
  return invokeFn<void>("media_native_audio_set_participant_gain", {
    participantId,
    gain,
    muted,
  });
}

export function setNativeAudioProcessing(
  opts: { echoCancellation: boolean; noiseSuppression: boolean; autoGainControl: boolean },
  invokeFn: InvokeFn = invoke,
): Promise<void> {
  return invokeFn<void>("media_native_audio_set_processing", {
    echoCancellation: opts.echoCancellation,
    noiseSuppression: opts.noiseSuppression,
    autoGainControl: opts.autoGainControl,
  });
}

export function setNativeAudioInputDevice(
  device: string | null,
  invokeFn: InvokeFn = invoke,
): Promise<string | null> {
  return invokeFn<string | null>("media_native_audio_set_input_device", { device });
}

export function setNativeAudioOutputDevice(
  device: string | null,
  invokeFn: InvokeFn = invoke,
): Promise<string | null> {
  return invokeFn<string | null>("media_native_audio_set_output_device", { device });
}

export function disconnectNativeAudio(invokeFn: InvokeFn = invoke): Promise<void> {
  return invokeFn<void>("media_native_audio_disconnect");
}

export function syncNativeVisibleCameras(
  identities: string[] | null,
  invokeFn: InvokeFn = invoke,
): Promise<void> {
  return invokeFn<void>("media_native_video_sync_visible_cameras", { identities });
}

export function startNativeScreenAudio(
  targetId: string | null,
  invokeFn: InvokeFn = invoke,
): Promise<boolean> {
  return invokeFn<boolean>("media_native_screen_audio_start", { targetId });
}

export function stopNativeScreenAudio(invokeFn: InvokeFn = invoke): Promise<void> {
  return invokeFn<void>("media_native_screen_audio_stop");
}

export interface NativeDesktopSourceDto {
  id: string;
  kind: string;
  title: string;
  display_id: number;
}

export interface NativeScreenStartResultDto {
  started: boolean;
  width: number;
  height: number;
}

export function listNativeDesktopSources(
  invokeFn: InvokeFn = invoke,
): Promise<NativeDesktopSourceDto[]> {
  return invokeFn<NativeDesktopSourceDto[]>("media_native_list_desktop_sources");
}

export function startNativeScreenCapture(
  opts: {
    sourceId?: string | null;
    preset?: "720p30" | "1080p60";
    contentHint?: "detail" | "motion";
  },
  invokeFn: InvokeFn = invoke,
): Promise<NativeScreenStartResultDto> {
  return invokeFn<NativeScreenStartResultDto>("media_native_screen_capture_start", {
    sourceId: opts.sourceId ?? null,
    preset: opts.preset ?? "720p30",
    contentHint: opts.contentHint ?? null,
  });
}

export function stopNativeScreenCapture(invokeFn: InvokeFn = invoke): Promise<void> {
  return invokeFn<void>("media_native_screen_capture_stop");
}

export function selectAudioTransportBackend(
  opts: { preferNativeAudio?: boolean; hasVideo?: boolean; platform?: string },
  status: NativeAudioEngineStatusDto | null | undefined,
): "native-audio" | "livekit-js" {
  if (
    opts.preferNativeAudio &&
    status?.ready_for_calls === true &&
    status?.sframe_supported === true
  ) {
    if (!opts.hasVideo) {
      return "native-audio";
    }
    const plat = (opts.platform || "").trim().toLowerCase();
    const isWinOrMac = plat === "windows" || plat === "macos";
    if (isWinOrMac && status?.native_screen_capture_supported !== true) {
      // Keep Windows/macOS video sessions on WebView2/WKWebView HW H.264 + Simulcast
      // until Wave 32.3 direct Rust OS screen capture is enabled.
      return "livekit-js";
    }
    if (status?.video_supported === true) {
      return "native-audio";
    }
  }
  return "livekit-js";
}

export interface LoopbackWorkletNode {
  port: {
    postMessage(message: unknown, transfer?: Transferable[]): void;
  };
  connect(dest: unknown): void;
  disconnect(): void;
}

export interface LoopbackAudioContext {
  currentTime: number;
  sampleRate?: number;
  state?: string;
  audioWorklet?: {
    addModule(moduleUrl: string): Promise<void>;
  };
  createBuffer(channels: number, length: number, sampleRate: number): LoopbackAudioBuffer;
  createBufferSource(): LoopbackBufferSourceNode;
  createMediaStreamDestination(): LoopbackAudioDestinationNode;
  resume?(): Promise<void>;
  close?(): Promise<void>;
}

export interface AppAudioLoopbackTrackDeps {
  invokeFn?: InvokeFn;
  listenFn?: ListenFn;
  createAudioContext?: () => LoopbackAudioContext | null;
  createWorkletNode?: (
    ctx: LoopbackAudioContext,
    name: string,
  ) => Promise<LoopbackWorkletNode | null>;
  createChannel?: (
    onMessage: (raw: ArrayBuffer | Uint8Array) => void,
  ) => { onmessage: ((raw: ArrayBuffer | Uint8Array) => void) | null };
}

export interface NativeRustMediaTransportDeps {
  invokeFn?: InvokeFn;
  listenFn?: ListenFn;
  createAudioContext?: () => LoopbackAudioContext | null;
}

export const APP_AUDIO_PCM_EVENT = "media-app-audio-pcm";
const MAX_BUFFER_LEAD_SECONDS = 0.25;
const JITTER_CUSHION_SECONDS = 0.02;
const MAX_QUEUED_SOURCES = 16;

let preferredAppAudioTargetId: string | null = null;

export function setPreferredAppAudioTargetId(targetId: string | null | undefined): void {
  const trimmed = typeof targetId === "string" ? targetId.trim() : "";
  preferredAppAudioTargetId = trimmed.length > 0 ? trimmed : null;
}

export function getPreferredAppAudioTargetId(): string | null {
  return preferredAppAudioTargetId;
}

function defaultAudioContextFactory(): LoopbackAudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor() as unknown as LoopbackAudioContext;
  } catch {
    return null;
  }
}

export function getNativeMediaCapabilities(
  invokeFn: InvokeFn = invoke,
): Promise<NativeMediaCapabilitiesDto> {
  return invokeFn<NativeMediaCapabilitiesDto>("media_native_capabilities");
}

export function listAudioApps(invokeFn: InvokeFn = invoke): Promise<AudioAppDto[]> {
  return invokeFn<AudioAppDto[]>("media_list_audio_apps");
}

export function startAppAudioCapture(
  targetId: string | null,
  invokeFn: InvokeFn = invoke,
  onPcm?: unknown,
): Promise<boolean> {
  if (onPcm) {
    return invokeFn<boolean>("media_start_app_audio_capture_channel", {
      targetId,
      onPcm,
    });
  }
  return invokeFn<boolean>("media_start_app_audio_capture", { targetId });
}

export function stopAppAudioCapture(invokeFn: InvokeFn = invoke): Promise<void> {
  return invokeFn<void>("media_stop_app_audio_capture");
}

export function listCaptureSources(invokeFn: InvokeFn = invoke): Promise<CaptureSourceDto[]> {
  return invokeFn<CaptureSourceDto[]>("media_list_capture_sources");
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return globalThis.btoa(binary);
}

export function pcmS16LeBase64ToFloat32(b64: string): Float32Array {
  if (!b64) return new Float32Array(0);
  const binary = globalThis.atob(b64.trim());
  const byteLen = binary.length;
  const sampleCount = Math.floor(byteLen / 2);
  if (sampleCount <= 0) return new Float32Array(0);

  const bytes = new Uint8Array(sampleCount * 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = binary.charCodeAt(i) & 0xff;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    const sample = view.getInt16(i * 2, true);
    const normalized = sample < 0 ? sample / 32768 : sample / 32767;
    out[i] = normalized < -1 ? -1 : normalized > 1 ? 1 : normalized;
  }
  return out;
}

export class AppAudioLoopbackTrack {
  private readonly invokeFn: InvokeFn;
  private readonly listenFn: ListenFn;
  private readonly createAudioContextFn: () => LoopbackAudioContext | null;
  private readonly createWorkletNodeFn?: (
    ctx: LoopbackAudioContext,
    name: string,
  ) => Promise<LoopbackWorkletNode | null>;
  private readonly createChannelFn?: (
    onMessage: (raw: ArrayBuffer | Uint8Array) => void,
  ) => { onmessage: ((raw: ArrayBuffer | Uint8Array) => void) | null };

  private ctx: LoopbackAudioContext | null = null;
  private destination: LoopbackAudioDestinationNode | null = null;
  private workletNode: LoopbackWorkletNode | null = null;
  private track: MediaStreamTrack | null = null;
  private unlisten: (() => void) | null = null;
  private activeSources = new Set<LoopbackBufferSourceNode>();
  private targetId: string | null = null;
  private nextPlayTime = 0;
  private droppedChunks = 0;
  private stopped = true;
  private captureAttempted = false;
  private usingWorklet = false;

  constructor(deps: AppAudioLoopbackTrackDeps = {}) {
    this.invokeFn = deps.invokeFn ?? invoke;
    this.listenFn = deps.listenFn ?? listen;
    this.createAudioContextFn = deps.createAudioContext ?? defaultAudioContextFactory;
    this.createWorkletNodeFn = deps.createWorkletNode;
    this.createChannelFn = deps.createChannel;
  }

  getTrack(): MediaStreamTrack | null {
    return this.track;
  }

  getTargetId(): string | null {
    return this.targetId;
  }

  getDroppedChunks(): number {
    return this.droppedChunks;
  }

  isUsingWorklet(): boolean {
    return this.usingWorklet;
  }

  private async tryInitWorklet(ctx: LoopbackAudioContext): Promise<LoopbackWorkletNode | null> {
    if (this.createWorkletNodeFn) {
      return this.createWorkletNodeFn(ctx, "campfire-app-audio-loopback").catch(() => null);
    }
    if (
      !ctx.audioWorklet ||
      typeof ctx.audioWorklet.addModule !== "function" ||
      typeof AudioWorkletNode === "undefined"
    ) {
      return null;
    }
    try {
      const workletMod = await import("../workers/appAudioLoopback.worklet.ts?worker&url");
      await ctx.audioWorklet.addModule(workletMod.default);
      const node = new AudioWorkletNode(ctx as unknown as BaseAudioContext, "campfire-app-audio-loopback", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      return node as unknown as LoopbackWorkletNode;
    } catch {
      return null;
    }
  }

  async start(targetId: string | null): Promise<MediaStreamTrack> {
    if (!this.stopped || this.ctx || this.unlisten || this.captureAttempted) {
      await this.stop();
    }

    const ctx = this.createAudioContextFn();
    if (!ctx) {
      throw new Error("AudioContext is unavailable for per-app audio loopback.");
    }

    this.ctx = ctx;
    this.targetId = targetId;
    this.nextPlayTime = 0;
    this.droppedChunks = 0;
    this.stopped = false;
    this.usingWorklet = false;

    try {
      const dest = ctx.createMediaStreamDestination();
      this.destination = dest;
      const track = dest.stream.getAudioTracks()[0] ?? null;
      if (!track) {
        throw new Error("Failed to allocate MediaStreamTrack for per-app audio loopback.");
      }
      this.track = track;
      if (ctx.state === "suspended") {
        void ctx.resume?.().catch(() => {});
      }

      const workletNode = await this.tryInitWorklet(ctx);
      if (this.stopped) {
        workletNode?.disconnect();
        throw new Error("Per-app audio loopback was stopped during startup.");
      }

      if (workletNode) {
        this.workletNode = workletNode;
        this.usingWorklet = true;
        workletNode.connect(dest);

        const handleBinary = (raw: ArrayBuffer | Uint8Array) => {
          if (this.stopped || !this.workletNode) return;
          const decoded = decodeCfapPcmFrame(raw);
          if (!decoded || decoded.samples.length === 0) return;
          const mono =
            decoded.channels === 1
              ? decoded.samples
              : (() => {
                  const m = new Float32Array(decoded.frameCount);
                  for (let i = 0; i < decoded.frameCount; i++) {
                    let sum = 0;
                    for (let c = 0; c < decoded.channels; c++) {
                      sum += decoded.samples[i * decoded.channels + c];
                    }
                    m[i] = sum / decoded.channels;
                  }
                  return m;
                })();
          this.workletNode.port.postMessage({ type: "pcm", samples: mono }, [mono.buffer]);
        };

        const channel = this.createChannelFn
          ? this.createChannelFn(handleBinary)
          : (() => {
              const ch = new Channel<ArrayBuffer | Uint8Array>();
              ch.onmessage = handleBinary;
              return ch;
            })();

        this.captureAttempted = true;
        const ok = await startAppAudioCapture(targetId, this.invokeFn, channel);
        if (!ok) {
          throw new Error("Native per-app audio capture did not start.");
        }
        if (this.stopped) {
          throw new Error("Per-app audio loopback was stopped during startup.");
        }
        return track;
      }

      // Legacy fallback when AudioWorklet is unavailable (e.g. unit tests / older WebKitGTK).
      const unlisten = await this.listenFn<AppAudioPcmPayload>(
        APP_AUDIO_PCM_EVENT,
        (ev) => {
          this.handlePcmPayload(ev?.payload);
        },
      );
      if (this.stopped) {
        unlisten();
        throw new Error("Per-app audio loopback was stopped during startup.");
      }
      this.unlisten = unlisten;

      this.captureAttempted = true;
      const ok = await startAppAudioCapture(targetId, this.invokeFn);
      if (!ok) {
        throw new Error("Native per-app audio capture did not start.");
      }
      if (this.stopped) {
        throw new Error("Per-app audio loopback was stopped during startup.");
      }
      return track;
    } catch (err) {
      await this.stop();
      throw err;
    }
  }

  private handlePcmPayload(payload: AppAudioPcmPayload | undefined): void {
    if (this.stopped || !this.ctx || !this.destination || !payload) return;
    if (this.targetId && payload.target_id !== this.targetId) return;

    const sampleRate = Number(payload.sample_rate);
    const rawChannels = Number(payload.channels);
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) return;
    if (!Number.isFinite(rawChannels) || rawChannels < 1) return;
    if (typeof payload.pcm_s16le_b64 !== "string" || payload.pcm_s16le_b64.length > 65536) return;
    const channels = Math.min(8, Math.floor(rawChannels));

    let interleaved: Float32Array;
    try {
      interleaved = pcmS16LeBase64ToFloat32(payload.pcm_s16le_b64);
    } catch {
      return;
    }
    const frameCount = Math.floor(interleaved.length / channels);
    if (frameCount <= 0) return;

    const ctx = this.ctx;
    const now = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
    if (this.nextPlayTime < now) {
      this.nextPlayTime = now + JITTER_CUSHION_SECONDS;
    }
    // Bounded queue / drift guard to keep audio latency low.
    if (
      this.nextPlayTime - now > MAX_BUFFER_LEAD_SECONDS ||
      this.activeSources.size >= MAX_QUEUED_SOURCES
    ) {
      this.droppedChunks += 1;
      return;
    }

    let buffer: LoopbackAudioBuffer;
    try {
      buffer = ctx.createBuffer(channels, frameCount, sampleRate);
    } catch {
      return;
    }
    for (let ch = 0; ch < channels; ch++) {
      if (typeof buffer.copyToChannel === "function") {
        const channelData = new Float32Array(frameCount);
        for (let i = 0; i < frameCount; i++) {
          channelData[i] = interleaved[i * channels + ch];
        }
        buffer.copyToChannel(channelData, ch);
      } else if (typeof buffer.getChannelData === "function") {
        const channelData = buffer.getChannelData(ch);
        for (let i = 0; i < frameCount; i++) {
          channelData[i] = interleaved[i * channels + ch];
        }
      }
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.destination);
    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      try {
        source.disconnect();
      } catch {
        // ignore
      }
    };
    source.start(this.nextPlayTime);
    this.nextPlayTime += frameCount / sampleRate;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const shouldStopCapture = this.captureAttempted;
    this.captureAttempted = false;

    const unlisten = this.unlisten;
    this.unlisten = null;
    if (unlisten) {
      try {
        unlisten();
      } catch {
        // ignore
      }
    }

    for (const source of [...this.activeSources]) {
      this.activeSources.delete(source);
      source.onended = null;
      try {
        source.stop?.();
      } catch {
        // ignore
      }
      try {
        source.disconnect();
      } catch {
        // ignore
      }
    }

    const workletNode = this.workletNode;
    this.workletNode = null;
    this.usingWorklet = false;
    if (workletNode) {
      try {
        workletNode.port.postMessage({ type: "reset" });
      } catch {
        // ignore
      }
      try {
        workletNode.disconnect();
      } catch {
        // ignore
      }
    }

    const dest = this.destination;
    this.destination = null;
    if (dest) {
      try {
        dest.disconnect?.();
      } catch {
        // ignore
      }
    }

    const track = this.track;
    this.track = null;
    if (track) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }

    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) {
      await ctx.close?.().catch(() => {});
    }

    this.targetId = null;
    this.nextPlayTime = 0;

    if (shouldStopCapture) {
      try {
        await stopAppAudioCapture(this.invokeFn);
      } catch {
        // ignore teardown IPC errors
      }
    }
  }
}

function defaultMediaState(): MediaState {
  return { ...INITIAL_MEDIA_STATE, participants: [] };
}

export class NativeRustMediaTransport implements MediaTransport {
  private readonly invokeFn: InvokeFn;
  private readonly listenFn: ListenFn;
  private readonly createAudioContextFn: () => LoopbackAudioContext | null;

  private state: MediaState = defaultMediaState();
  private listeners = new Set<(state: MediaState) => void>();
  private activeParams: MediaConnectParams | null = null;
  private loopback: AppAudioLoopbackTrack | null = null;
  private connected = false;

  constructor(deps: NativeRustMediaTransportDeps = {}) {
    this.invokeFn = deps.invokeFn ?? invoke;
    this.listenFn = deps.listenFn ?? listen;
    this.createAudioContextFn = deps.createAudioContext ?? defaultAudioContextFactory;
  }

  getState(): MediaState {
    return {
      ...this.state,
      participants: this.state.participants.map((p) => ({ ...p })),
    };
  }

  onStateChange(listener: (state: MediaState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getState();
    for (const fn of this.listeners) {
      fn(snap);
    }
  }

  async connect(params: MediaConnectParams): Promise<void> {
    const inputMode = params.inputMode ?? "voice_activity";
    const mekCopy = new Uint8Array(32);

    const failClosed = (reason: string): never => {
      this.connected = false;
      this.activeParams = null;
      this.state = {
        ...defaultMediaState(),
        status: "error",
        mode: params.mode,
        accountKey: params.accountKey,
        channelId: params.channelId,
        dmId: params.dmId ?? null,
        callId: params.callId ?? null,
        title: params.title,
        e2eeActive: false,
        e2eeBlockedReason: reason,
        error: reason,
        inputMode,
      };
      this.emit();
      throw new Error(reason);
    };

    try {
      if (!validateSframeMek(params.mek)) {
        failClosed(
          "Missing or invalid 32-byte SFrame MEK; refusing unencrypted native media connection.",
        );
      }
      const validMek = params.mek as Uint8Array;
      const startMic = params.startMicEnabled ?? inputMode !== "push_to_talk";
      const startCam = Boolean(params.startWithVideo);

      this.state = {
        ...defaultMediaState(),
        status: "connecting",
        mode: params.mode,
        accountKey: params.accountKey,
        channelId: params.channelId,
        dmId: params.dmId ?? null,
        callId: params.callId ?? null,
        title: params.title,
        e2eeActive: false,
        e2eeBlockedReason: null,
        error: null,
        micEnabled: startMic,
        camEnabled: startCam,
        inputMode,
        isFederated: Boolean(params.isFederated),
      };
      this.emit();

      mekCopy.set(validMek);
      const mekB64 = bytesToBase64(mekCopy);
      mekCopy.fill(0);
      validMek.fill(0);

      const res = await this.invokeFn<NativeConnectResultDto>("media_native_connect", {
        params: {
          livekit_url: params.livekitUrl,
          token: params.token,
          mek_b64: mekB64,
          server_url: params.serverUrl,
          start_mic_enabled: startMic,
          start_cam_enabled: startCam,
        },
      });

      if (!res || !res.connected || !res.e2ee_enabled) {
        try {
          await this.invokeFn("media_native_disconnect");
        } catch {
          // ignore
        }
        const detail = res?.error ? ` (${res.error})` : "";
        failClosed(
          `Native media transport refused connection without confirmed SFrame E2EE${detail}.`,
        );
      }

      this.connected = true;
      this.activeParams = params;
      this.state.status = "connected";
      this.state.e2eeActive = true;
      this.state.e2eeBlockedReason = null;
      this.state.error = null;
      this.emit();
    } catch (err) {
      if (this.state.status !== "error") {
        const msg = err instanceof Error ? err.message : String(err);
        try {
          await this.invokeFn("media_native_disconnect");
        } catch {
          // ignore
        }
        this.connected = false;
        this.activeParams = null;
        this.state = {
          ...defaultMediaState(),
          status: "error",
          mode: params.mode,
          accountKey: params.accountKey,
          channelId: params.channelId,
          dmId: params.dmId ?? null,
          callId: params.callId ?? null,
          title: params.title,
          e2eeActive: false,
          e2eeBlockedReason: this.state.e2eeBlockedReason,
          error: msg,
          inputMode,
        };
        this.emit();
      }
      throw err;
    } finally {
      mekCopy.fill(0);
      if (params.mek instanceof Uint8Array) {
        params.mek.fill(0);
      }
    }
  }

  async disconnect(): Promise<void> {
    const params = this.activeParams;
    const api = params?.roomApi ?? null;
    this.activeParams = null;
    this.connected = false;

    if (this.loopback) {
      const lb = this.loopback;
      this.loopback = null;
      await lb.stop().catch(() => {});
    }
    try {
      await stopAppAudioCapture(this.invokeFn);
    } catch {
      // ignore
    }
    try {
      await this.invokeFn("media_native_disconnect");
    } catch {
      // ignore
    }

    this.state = { ...defaultMediaState(), inputMode: this.state.inputMode };
    this.emit();

    if (params && api) {
      if (params.mode === "channel" && api.leaveChannel) {
        await api.leaveChannel(params.channelId).catch(() => {});
      } else if (params.mode === "dm_call" && params.dmId && api.endDmCall) {
        await api.endDmCall(params.dmId, params.callId ?? undefined).catch(() => {});
      }
    }
  }

  async setMicEnabled(enabled: boolean): Promise<void> {
    this.state.micEnabled = enabled;
    if (this.connected) {
      await this.invokeFn("media_native_set_mic", { enabled });
    }
    this.emit();
  }

  async setCamEnabled(enabled: boolean): Promise<void> {
    this.state.camEnabled = enabled;
    if (this.connected) {
      await this.invokeFn("media_native_set_cam", { enabled });
    }
    this.emit();
  }

  async startScreenShare(_options?: ScreenShareOptions): Promise<boolean> {
    // Native Rust video capture publish is not exposed by the Wave 1B IPC contract yet.
    return false;
  }

  async stopScreenShare(): Promise<void> {
    if (this.loopback) {
      const lb = this.loopback;
      this.loopback = null;
      await lb.stop().catch(() => {});
    }
    try {
      await stopAppAudioCapture(this.invokeFn);
    } catch {
      // ignore
    }
    this.state.screenSharing = false;
    this.emit();
  }

  setParticipantVolume(identity: string, volume: number): void {
    const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(2, volume)) : 1;
    this.state.participants = this.state.participants.map((p) =>
      p.identity === identity ? { ...p, volume: clamped } : p,
    );
    this.emit();
  }

  setParticipantMuted(identity: string, muted: boolean): void {
    this.state.participants = this.state.participants.map((p) =>
      p.identity === identity ? { ...p, localMuted: Boolean(muted) } : p,
    );
    this.emit();
  }

  setScreenWatched(identity: string, watched: boolean): void {
    if (!watched && this.state.spotlightIdentity === identity) {
      this.state.spotlightIdentity = null;
    }
    this.state.participants = this.state.participants.map((p) =>
      p.identity === identity ? { ...p, screenWatched: Boolean(watched) } : p,
    );
    this.emit();
  }

  setDeafened(deafened: boolean): void {
    this.state.deafened = Boolean(deafened);
    this.emit();
  }

  setSpotlight(identity: string | null): void {
    this.state.spotlightIdentity = identity;
    this.emit();
  }

  setInputMode(mode: InputMode): void {
    this.state.inputMode = mode;
    this.emit();
  }

  async updateSFrameKey(newMek: Uint8Array): Promise<void> {
    if (!validateSframeMek(newMek)) {
      const raw = newMek as unknown;
      if (raw instanceof Uint8Array) raw.fill(0);
      throw new Error("Invalid 32-byte SFrame MEK for rotation.");
    }
    const copy = new Uint8Array(32);
    try {
      copy.set(newMek);
      const mekB64 = bytesToBase64(copy);
      copy.fill(0);
      await this.invokeFn("media_native_update_sframe_key", { mekB64 });
    } finally {
      copy.fill(0);
      newMek.fill(0);
    }
  }

  async enumerateDevices(): Promise<MediaDeviceListDto> {
    return { audioInputs: [], audioOutputs: [], videoInputs: [] };
  }

  async switchInputDevice(_deviceId: string, _label?: string): Promise<void> {
    // Managed by native backend once device switching IPC is added.
  }

  async switchOutputDevice(_deviceId: string, _label?: string): Promise<void> {
    // Managed by native backend once device switching IPC is added.
  }

  async switchVideoDevice(_deviceId: string, _label?: string): Promise<void> {
    // Managed by native backend once device switching IPC is added.
  }

  createAppAudioLoopback(): AppAudioLoopbackTrack {
    return new AppAudioLoopbackTrack({
      invokeFn: this.invokeFn,
      listenFn: this.listenFn,
      createAudioContext: this.createAudioContextFn,
    });
  }
}
