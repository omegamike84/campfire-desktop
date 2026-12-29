import { invoke } from "@tauri-apps/api/core";
import type { FederatedCallJoinInfo } from "@campfire/sdk/browser";
import type { AccountRuntimeState } from "./accountManager";
import { INITIAL_MEDIA_STATE, type InputMode, type MediaState, type ParticipantTile } from "../types.ts";
import {
  AppAudioLoopbackTrack,
  getPreferredAppAudioTargetId,
  stopAppAudioCapture,
} from "./nativeMediaBridge.ts";

export interface PreferredMediaDevices {
  input?: string;
  output?: string;
  video?: string;
}

export interface ScreenShareOptions {
  preset?: "720p30" | "1080p60";
  includeAudio?: boolean;
  appAudioTargetId?: string;
}

export interface AppAudioLoopbackLike {
  start(targetId: string | null): Promise<MediaStreamTrack>;
  stop(): Promise<void>;
}

export interface OutputDeviceDto {
  id: string;
  label: string;
  is_default: boolean;
}

export interface MediaDeviceOption {
  deviceId: string;
  label: string;
  kind: "audioinput" | "audiooutput" | "videoinput";
}

export interface MediaDeviceListDto {
  audioInputs: MediaDeviceOption[];
  audioOutputs: MediaDeviceOption[];
  videoInputs: MediaDeviceOption[];
}

export interface MediaRoomApi {
  leaveChannel?: (channelId: string) => Promise<unknown>;
  endDmCall?: (dmId: string, callId?: string) => Promise<unknown>;
  startStream?: (
    channelId: string,
    options: { streamType?: string; preset?: string; hasAudio?: boolean },
  ) => Promise<unknown>;
  stopStream?: (channelId: string) => Promise<unknown>;
}

export interface MediaConnectParams {
  mode: "channel" | "dm_call";
  accountKey: string;
  channelId: string;
  dmId?: string | null;
  callId?: string | null;
  title: string;
  serverUrl: string;
  caPem?: string | null;
  federatedCaPem?: string | null;
  livekitUrl: string;
  token: string;
  mek: Uint8Array | null | undefined;
  startWithVideo?: boolean;
  startMicEnabled?: boolean;
  inputMode?: InputMode;
  isFederated?: boolean;
  relayOnly?: boolean;
  relayIceServers?: RTCIceServer[];
  preferredDevices?: PreferredMediaDevices;
  roomApi?: MediaRoomApi;
}

export interface MediaTransport {
  connect(params: MediaConnectParams): Promise<void>;
  disconnect(): Promise<void>;
  setMicEnabled(enabled: boolean): Promise<void>;
  setCamEnabled(enabled: boolean): Promise<void>;
  startScreenShare(options?: ScreenShareOptions): Promise<boolean>;
  stopScreenShare(): Promise<void>;
  setParticipantVolume(identity: string, volume: number): void;
  setParticipantMuted(identity: string, muted: boolean): void;
  setScreenWatched(identity: string, watched: boolean): void;
  setDeafened(deafened: boolean): void;
  setSpotlight(identity: string | null): void;
  setInputMode(mode: InputMode): void;
  switchInputDevice(deviceId: string, label?: string): Promise<void>;
  switchOutputDevice(deviceId: string, label?: string): Promise<void>;
  switchVideoDevice(deviceId: string, label?: string): Promise<void>;
  updateSFrameKey(newMek: Uint8Array): Promise<void>;
  enumerateDevices(): Promise<MediaDeviceListDto>;
  getState(): MediaState;
  onStateChange(listener: (state: MediaState) => void): () => void;
}

export interface ProxyOps {
  startWss(targetWssUrl: string, serverUrl: string): Promise<{ proxy_id: string; local_ws_url: string }>;
  stopWss(proxyId: string): Promise<void>;
}

export interface AudioOutputOps {
  listOutputs(): Promise<OutputDeviceDto[]>;
  applyOutput(labelOrId: string): Promise<unknown>;
}

export interface LiveKitLikeTrack {
  mediaStreamTrack?: MediaStreamTrack | null;
  kind?: string;
  stop?: () => void;
}

export interface LiveKitLikePublication {
  kind: string;
  source?: string;
  track?: LiveKitLikeTrack | null;
  isMuted?: boolean;
  isSubscribed?: boolean;
  setSubscribed?: (subscribed: boolean) => void;
}

export interface LiveKitLikeParticipant {
  identity: string;
  name?: string;
  isMicrophoneEnabled?: boolean;
  isCameraEnabled?: boolean;
  isScreenShareEnabled?: boolean;
  trackPublications: Map<string, LiveKitLikePublication>;
}

export interface LiveKitLikeLocalParticipant extends LiveKitLikeParticipant {
  setMicrophoneEnabled(
    enabled: boolean,
    options?: AudioProcessingPrefs | Record<string, unknown>,
  ): Promise<unknown>;
  setCameraEnabled(enabled: boolean): Promise<unknown>;
  publishTrack(track: MediaStreamTrack, options?: Record<string, unknown>): Promise<unknown>;
  unpublishTrack(track: MediaStreamTrack, stopOnUnpublish?: boolean): Promise<unknown>;
}

export interface LiveKitLikeRoom {
  localParticipant: LiveKitLikeLocalParticipant;
  remoteParticipants: Map<string, LiveKitLikeParticipant>;
  on(event: string, listener: (...args: any[]) => void): unknown;
  connect(url: string, token: string, opts?: Record<string, unknown>): Promise<void>;
  disconnect(): Promise<void>;
  setE2EEEnabled(enabled: boolean): Promise<void>;
  switchActiveDevice(kind: "audioinput" | "audiooutput" | "videoinput", deviceId: string): Promise<unknown>;
}

export interface LiveKitLikeModule {
  isE2EESupported(): boolean;
  ExternalE2EEKeyProvider: new () => { setKey(key: ArrayBufferLike): Promise<void> };
  Room: new (options: Record<string, unknown>) => LiveKitLikeRoom;
  RoomEvent: Record<string, string>;
  Track?: { Source?: Record<string, string> };
}

export interface LiveKitTransportDeps {
  lkLoader?: () => Promise<LiveKitLikeModule>;
  proxyOps?: ProxyOps;
  audioOutputOps?: AudioOutputOps;
  getDisplayMedia?: (constraints: DisplayMediaStreamOptions) => Promise<MediaStream>;
  enumerateNavigatorDevices?: () => Promise<MediaDeviceInfo[]>;
  createWorker?: () => Worker | null;
  createAudioContext?: () => AudioContext | null;
  createAudioElement?: () => HTMLAudioElement | null;
  createAppAudioLoopback?: () => AppAudioLoopbackLike;
  stopAppAudioCapture?: () => Promise<void>;
}

interface RemoteAudioPipeline {
  trackId: string;
  source: MediaStreamAudioSourceNode | null;
  gain: GainNode | null;
  el: HTMLAudioElement | null;
}

const DEFAULT_PROXY_OPS: ProxyOps = {
  startWss: (targetWssUrl, serverUrl) =>
    invoke<{ proxy_id: string; local_ws_url: string }>("proxy_start_wss", {
      targetWssUrl,
      serverUrl,
    }),
  stopWss: async (proxyId) => {
    await invoke("proxy_stop_wss", { proxyId });
  },
};

const DEFAULT_AUDIO_OUTPUT_OPS: AudioOutputOps = {
  listOutputs: () =>
    invoke<OutputDeviceDto[]>("media_list_output_devices").catch(() => []),
  applyOutput: (labelOrId) =>
    invoke("media_apply_output_device", { labelOrId }).catch(() => 0),
};

export const AUDIO_PROCESSING_STORAGE_KEY = "campfire_desktop_audio_processing_v1";

export interface AudioProcessingPrefs {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
}

let activeAudioProcessingPrefs: AudioProcessingPrefs | null = null;

export function setActiveAudioProcessingPrefs(prefs?: Partial<AudioProcessingPrefs> | null): void {
  if (!prefs || typeof prefs !== "object") {
    activeAudioProcessingPrefs = null;
    return;
  }
  activeAudioProcessingPrefs = {
    echoCancellation: prefs.echoCancellation ?? true,
    noiseSuppression: prefs.noiseSuppression ?? true,
    autoGainControl: prefs.autoGainControl ?? true,
  };
}

export function loadAudioProcessingPrefs(): AudioProcessingPrefs {
  if (activeAudioProcessingPrefs) {
    return { ...activeAudioProcessingPrefs };
  }
  return {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
}

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(2, value));
}

export function validateSframeMek(mek: unknown): mek is Uint8Array {
  return mek instanceof Uint8Array && mek.byteLength === 32;
}

export function filterTurnOnlyIceServers(
  servers: ReadonlyArray<{ urls?: string | string[]; username?: string | null; credential?: string | null }> | null | undefined,
): RTCIceServer[] {
  if (!Array.isArray(servers)) return [];
  const out: RTCIceServer[] = [];
  for (const entry of servers) {
    if (!entry || !entry.urls) continue;
    const rawUrls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    const turnUrls = rawUrls
      .map((u: unknown) => String(u ?? "").trim())
      .filter((u: string) => /^turns?:/i.test(u));
    if (turnUrls.length === 0) continue;
    const item: RTCIceServer = { urls: turnUrls };
    if (entry.username) item.username = String(entry.username);
    if (entry.credential) item.credential = String(entry.credential);
    out.push(item);
  }
  return out;
}

export function shouldUseWssProxy(caPem?: string | null, livekitUrl?: string): boolean {
  if (!caPem || !caPem.trim()) return false;
  if (!livekitUrl) return false;
  return /^wss:\/\//i.test(livekitUrl.trim());
}

function isScreenShareSource(source: string | undefined, lk: LiveKitLikeModule | null): boolean {
  if (!source) return false;
  const s = source.toLowerCase();
  const enumVal = lk?.Track?.Source?.ScreenShare?.toLowerCase();
  return s === "screen_share" || s === "screenshare" || (enumVal ? s === enumVal : false);
}

function isScreenShareAudioSource(source: string | undefined, lk: LiveKitLikeModule | null): boolean {
  if (!source) return false;
  const s = source.toLowerCase();
  const enumVal = lk?.Track?.Source?.ScreenShareAudio?.toLowerCase();
  return s === "screen_share_audio" || s === "screenshareaudio" || (enumVal ? s === enumVal : false);
}

function isCameraSource(source: string | undefined, lk: LiveKitLikeModule | null): boolean {
  if (!source) return true; // default video track if source is omitted
  const s = source.toLowerCase();
  const enumVal = lk?.Track?.Source?.Camera?.toLowerCase();
  if (enumVal && s === enumVal) return true;
  if (isScreenShareSource(source, lk)) return false;
  return s === "camera" || s === "unknown";
}

function defaultState(): MediaState {
  return { ...INITIAL_MEDIA_STATE, participants: [] };
}

export class LiveKitJsMediaTransport implements MediaTransport {
  private readonly lkLoader: () => Promise<LiveKitLikeModule>;
  private readonly proxyOps: ProxyOps;
  private readonly audioOutputOps: AudioOutputOps;
  private readonly getDisplayMediaFn: (constraints: DisplayMediaStreamOptions) => Promise<MediaStream>;
  private readonly enumerateNavigatorDevicesFn: () => Promise<MediaDeviceInfo[]>;
  private readonly createWorkerFn: () => Worker | null;
  private readonly createAudioContextFn: () => AudioContext | null;
  private readonly createAudioElementFn: () => HTMLAudioElement | null;
  private readonly createAppAudioLoopbackFn: () => AppAudioLoopbackLike;
  private readonly stopAppAudioCaptureFn: () => Promise<void>;

  private lk: LiveKitLikeModule | null = null;
  private room: LiveKitLikeRoom | null = null;
  private keyProvider: { setKey(key: ArrayBufferLike): Promise<void> } | null = null;
  private worker: Worker | null = null;
  private proxyId: string | null = null;
  private activeParams: MediaConnectParams | null = null;
  private activeRoomApi: MediaRoomApi | null = null;
  private screenStream: MediaStream | null = null;
  private screenVideoTrack: MediaStreamTrack | null = null;
  private screenAudioTrack: MediaStreamTrack | null = null;
  private appAudioLoopback: AppAudioLoopbackLike | null = null;
  private activeAppAudioTargetId: string | undefined = undefined;
  private screenEndedHandler: (() => void) | null = null;
  private screenStreamRegistered = false;
  private preferredOutput = "Default";
  private outputRouteTimer: ReturnType<typeof setTimeout> | null = null;
  private state: MediaState = defaultState();
  private listeners = new Set<(state: MediaState) => void>();

  private speakingIds = new Set<string>();
  private participantVolumes = new Map<string, number>();
  private participantLocalMuted = new Map<string, boolean>();
  private screenWatchedMap = new Map<string, boolean>();
  private sharedAudioCtx: AudioContext | null = null;
  private audioResumeHandler: (() => void) | null = null;
  private audioPipelines = new Map<string, RemoteAudioPipeline>();
  private connectGen = 0;
  private disconnectPromise: Promise<void> | null = null;

  constructor(deps: LiveKitTransportDeps = {}) {
    this.lkLoader =
      deps.lkLoader ??
      (async () => (await import("livekit-client")) as unknown as LiveKitLikeModule);
    this.proxyOps = deps.proxyOps ?? DEFAULT_PROXY_OPS;
    this.audioOutputOps = deps.audioOutputOps ?? DEFAULT_AUDIO_OUTPUT_OPS;
    this.getDisplayMediaFn =
      deps.getDisplayMedia ??
      ((constraints) => {
        if (!navigator?.mediaDevices?.getDisplayMedia) {
          return Promise.reject(new Error("Screen sharing is unavailable in this environment."));
        }
        return navigator.mediaDevices.getDisplayMedia(constraints);
      });
    this.enumerateNavigatorDevicesFn =
      deps.enumerateNavigatorDevices ??
      (() => {
        if (!navigator?.mediaDevices?.enumerateDevices) return Promise.resolve([]);
        return navigator.mediaDevices.enumerateDevices().catch(() => []);
      });
    this.createWorkerFn =
      deps.createWorker ??
      (() => {
        if (typeof Worker === "undefined") return null;
        return new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), {
          type: "module",
        });
      });
    this.createAudioContextFn =
      deps.createAudioContext ??
      (() => {
        if (typeof window === "undefined") return null;
        const Ctor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        try {
          return new Ctor();
        } catch {
          return null;
        }
      });
    this.createAudioElementFn =
      deps.createAudioElement ??
      (() => {
        if (typeof document === "undefined") return null;
        const el = document.createElement("audio");
        el.autoplay = true;
        return el;
      });
    this.createAppAudioLoopbackFn =
      deps.createAppAudioLoopback ?? (() => new AppAudioLoopbackTrack());
    this.stopAppAudioCaptureFn =
      deps.stopAppAudioCapture ??
      (async () => {
        try {
          await stopAppAudioCapture();
        } catch {
          // ignore
        }
      });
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

  private applySinkId(target: string): void {
    const sinkId = !target || target === "Default" ? "" : target;
    try {
      const ctxAny = this.sharedAudioCtx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
      if (ctxAny && typeof ctxAny.setSinkId === "function") {
        void ctxAny.setSinkId(sinkId).catch(() => {});
      }
    } catch {
      // setSinkId may be unsupported on some runtimes
    }
    for (const pipe of this.audioPipelines.values()) {
      const elAny = pipe.el as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
      if (elAny && typeof elAny.setSinkId === "function") {
        void elAny.setSinkId(sinkId).catch(() => {});
      }
    }
  }

  private scheduleOutputRoute(labelOrId?: string): void {
    const target = labelOrId ?? this.preferredOutput;
    this.applySinkId(target);
    if (!target || target === "Default") return;
    void this.audioOutputOps.applyOutput(target);
    if (this.outputRouteTimer !== null) {
      clearTimeout(this.outputRouteTimer);
    }
    this.outputRouteTimer = setTimeout(() => {
      this.outputRouteTimer = null;
      this.applySinkId(this.preferredOutput);
      void this.audioOutputOps.applyOutput(this.preferredOutput);
    }, 450);
  }

  private ensureSharedAudioContext(): AudioContext | null {
    if (!this.sharedAudioCtx) {
      this.sharedAudioCtx = this.createAudioContextFn();
      if (this.sharedAudioCtx && typeof window !== "undefined" && !this.audioResumeHandler) {
        const resume = () => {
          if (this.sharedAudioCtx && this.sharedAudioCtx.state === "suspended") {
            void this.sharedAudioCtx.resume?.().catch(() => {});
          }
        };
        this.audioResumeHandler = resume;
        window.addEventListener("pointerdown", resume, { passive: true });
        window.addEventListener("keydown", resume, { passive: true });
      }
    }
    if (this.sharedAudioCtx && this.sharedAudioCtx.state === "suspended") {
      void this.sharedAudioCtx.resume?.().catch(() => {});
    }
    return this.sharedAudioCtx;
  }

  private closeSharedAudioContext(): void {
    if (this.audioResumeHandler && typeof window !== "undefined") {
      window.removeEventListener("pointerdown", this.audioResumeHandler);
      window.removeEventListener("keydown", this.audioResumeHandler);
      this.audioResumeHandler = null;
    }
    if (this.sharedAudioCtx) {
      const ctx = this.sharedAudioCtx;
      this.sharedAudioCtx = null;
      void ctx.close?.().catch(() => {});
    }
  }

  private syncAudioTrackPipeline(
    key: string,
    track: MediaStreamTrack | null,
    effectiveGain: number,
  ): boolean {
    if (!track) {
      this.teardownAudioPipeline(key);
      return false;
    }
    const existing = this.audioPipelines.get(key);
    if (existing && existing.trackId === track.id) {
      if (existing.gain) {
        existing.gain.gain.value = effectiveGain;
      }
      if (existing.el) {
        existing.el.volume = Math.max(0, Math.min(1, effectiveGain));
        existing.el.muted = effectiveGain === 0;
      }
      return true;
    }
    this.teardownAudioPipeline(key);
    const ctx = this.ensureSharedAudioContext();
    if (ctx && typeof MediaStream !== "undefined") {
      try {
        const stream = new MediaStream([track]);
        const source = ctx.createMediaStreamSource(stream);
        const gain = ctx.createGain();
        gain.gain.value = effectiveGain;
        source.connect(gain);
        gain.connect(ctx.destination);
        void ctx.resume?.().catch(() => {});
        this.audioPipelines.set(key, {
          trackId: track.id,
          source,
          gain,
          el: null,
        });
        return true;
      } catch {
        // fall through to <audio> element fallback
      }
    }
    const el = this.createAudioElementFn();
    if (el && typeof MediaStream !== "undefined") {
      try {
        el.srcObject = new MediaStream([track]);
        el.volume = Math.max(0, Math.min(1, effectiveGain));
        el.muted = effectiveGain === 0;
        const elAny = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
        if (typeof elAny.setSinkId === "function") {
          const sinkId = this.preferredOutput === "Default" ? "" : this.preferredOutput;
          void elAny.setSinkId(sinkId).catch(() => {});
        }
        void el.play?.().catch(() => {});
        this.audioPipelines.set(key, {
          trackId: track.id,
          source: null,
          gain: null,
          el,
        });
        return true;
      } catch {
        // ignore playback failure in headless tests
      }
    }
    return false;
  }

  private syncRemoteAudioPipelines(): void {
    const seen = new Set<string>();
    for (const tile of this.state.participants) {
      if (tile.isLocal) continue;
      const effectiveGain =
        this.state.deafened || tile.localMuted ? 0 : clampVolume(tile.volume);
      const micKey = `${tile.identity}:mic`;
      if (tile.audioTrack) {
        seen.add(micKey);
        this.syncAudioTrackPipeline(micKey, tile.audioTrack, effectiveGain);
      }
      const screenKey = `${tile.identity}:screen`;
      const screenAudio = tile.screenWatched ? (tile.screenAudioTrack ?? null) : null;
      if (screenAudio) {
        seen.add(screenKey);
        this.syncAudioTrackPipeline(screenKey, screenAudio, effectiveGain);
      }
    }
    for (const id of [...this.audioPipelines.keys()]) {
      if (!seen.has(id)) this.teardownAudioPipeline(id);
    }
  }

  private teardownAudioPipeline(key: string): void {
    const pipe = this.audioPipelines.get(key);
    if (!pipe) return;
    this.audioPipelines.delete(key);
    try {
      pipe.source?.disconnect();
    } catch {
      // ignore
    }
    try {
      pipe.gain?.disconnect();
    } catch {
      // ignore
    }
    if (pipe.el) {
      try {
        pipe.el.pause?.();
        pipe.el.srcObject = null;
      } catch {
        // ignore
      }
    }
  }

  private teardownParticipantAudio(identity: string): void {
    this.teardownAudioPipeline(`${identity}:mic`);
    this.teardownAudioPipeline(`${identity}:screen`);
  }

  private syncParticipants(): void {
    if (!this.room) return;
    const tiles: ParticipantTile[] = [];
    const setSubIfChanged = (pub: LiveKitLikePublication, target: boolean) => {
      if (typeof pub.setSubscribed !== "function") return;
      if (pub.isSubscribed === target) return;
      try {
        pub.setSubscribed(target);
      } catch {
        // ignore
      }
    };
    const collect = (p: LiveKitLikeParticipant, isLocal: boolean) => {
      let videoTrack: MediaStreamTrack | null = null;
      let screenTrack: MediaStreamTrack | null = null;
      let audioTrack: MediaStreamTrack | null = null;
      let screenAudioTrack: MediaStreamTrack | null = null;
      let hasScreenPub = false;
      const watched = isLocal ? true : (this.screenWatchedMap.get(p.identity) ?? false);
      for (const pub of p.trackPublications.values()) {
        const mst = pub.track?.mediaStreamTrack ?? null;
        if (pub.kind === "video") {
          if (isScreenShareSource(pub.source, this.lk)) {
            hasScreenPub = true;
            if (!isLocal) {
              setSubIfChanged(pub, watched);
              if (watched && mst) screenTrack = mst;
            } else if (mst) {
              screenTrack = mst;
            }
          } else if (isCameraSource(pub.source, this.lk)) {
            if (!isLocal) setSubIfChanged(pub, true);
            if (mst) videoTrack = mst;
          }
        } else if (pub.kind === "audio" && !isLocal) {
          if (isScreenShareAudioSource(pub.source, this.lk)) {
            setSubIfChanged(pub, watched);
            if (watched && mst) screenAudioTrack = mst;
          } else {
            setSubIfChanged(pub, true);
            if (mst) audioTrack = mst;
          }
        }
      }
      if (isLocal && this.screenVideoTrack && !screenTrack) {
        screenTrack = this.screenVideoTrack;
        hasScreenPub = true;
      }
      const volume = clampVolume(this.participantVolumes.get(p.identity) ?? 1);
      const localMuted = this.participantLocalMuted.get(p.identity) ?? false;
      const screenSharing = Boolean(p.isScreenShareEnabled || hasScreenPub || screenTrack);
      // Remote screen shares default to watched=false (opt-in "Watch Stream").
      const screenWatched = isLocal ? screenSharing : watched;
      tiles.push({
        identity: p.identity,
        name: p.name || p.identity,
        isLocal,
        isSpeaking: this.speakingIds.has(p.identity),
        muted: isLocal ? !this.state.micEnabled : p.isMicrophoneEnabled === false,
        camEnabled: isLocal ? this.state.camEnabled : Boolean(videoTrack || p.isCameraEnabled),
        screenSharing,
        screenWatched,
        volume,
        localMuted,
        videoTrack,
        screenTrack,
        audioTrack,
        screenAudioTrack,
      });
    };

    collect(this.room.localParticipant, true);
    for (const rp of this.room.remoteParticipants.values()) {
      collect(rp, false);
    }
    this.state.participants = tiles;
    this.syncRemoteAudioPipelines();
    this.emit();
  }

  async connect(params: MediaConnectParams): Promise<void> {
    const myGen = ++this.connectGen;
    const mek = params.mek;
    const mekCopy = new Uint8Array(32);
    let localRoom: LiveKitLikeRoom | null = null;
    let localWorker: Worker | null = null;
    let localProxyId: string | null = null;
    const inputMode = params.inputMode ?? "voice_activity";

    const failClosed = (reason: string): never => {
      this.state = {
        ...defaultState(),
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

    const cleanupLocal = async () => {
      if (localRoom) {
        const r = localRoom;
        localRoom = null;
        if (this.room === r) this.room = null;
        await r.disconnect().catch(() => {});
      }
      if (localWorker) {
        const w = localWorker;
        localWorker = null;
        if (this.worker === w) this.worker = null;
        try {
          w.terminate();
        } catch {
          // ignore
        }
      }
      if (localProxyId) {
        const pid = localProxyId;
        localProxyId = null;
        if (this.proxyId === pid) this.proxyId = null;
        await this.proxyOps.stopWss(pid).catch(() => {});
      }
    };

    try {
      await this.disconnectInternal(true, myGen);
      if (this.connectGen !== myGen) return;

      const lk = await this.lkLoader();
      if (this.connectGen !== myGen) return;
      this.lk = lk;

      // Fail-closed SFrame E2EE validation before any network connection.
      if (!lk.isE2EESupported()) {
        failClosed(
          "This runtime does not support SFrame E2EE (RTCRtpScriptTransform / Encoded Insertable Streams). Refusing unencrypted media connection.",
        );
      }

      if (!validateSframeMek(mek)) {
        failClosed(
          "Missing or invalid 32-byte SFrame MEK; refusing unencrypted media connection.",
        );
      }
      const validMek = mek as Uint8Array;

      this.activeParams = params;
      this.activeRoomApi = params.roomApi ?? null;
      this.speakingIds.clear();
      this.screenWatchedMap.clear();

      const startMic = params.startMicEnabled ?? inputMode !== "push_to_talk";
      const startVideo = Boolean(params.startWithVideo);

      this.state = {
        ...defaultState(),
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
        camEnabled: startVideo,
        inputMode,
        isFederated: Boolean(params.isFederated),
      };
      this.emit();

      mekCopy.set(validMek);

      let connectUrl = params.livekitUrl;
      const effectiveCaPem =
        params.isFederated && !params.relayOnly
          ? (params.federatedCaPem ?? null)
          : params.caPem;
      if (shouldUseWssProxy(effectiveCaPem, params.livekitUrl)) {
        const proxied = await this.proxyOps.startWss(params.livekitUrl, params.serverUrl);
        localProxyId = proxied.proxy_id;
        if (this.connectGen !== myGen) {
          await cleanupLocal();
          return;
        }
        this.proxyId = localProxyId;
        connectUrl = proxied.local_ws_url;
      }

      // Fail-closed E2EE worker creation BEFORE connecting to SFU.
      let worker: Worker | null = null;
      try {
        worker = this.createWorkerFn();
      } catch (err) {
        await cleanupLocal();
        const detail = err instanceof Error ? err.message : String(err);
        failClosed(`Failed to start SFrame encryption worker (${detail}). Refusing unencrypted media connection.`);
      }
      if (!worker) {
        await cleanupLocal();
        failClosed("SFrame encryption worker is unavailable in this runtime. Refusing unencrypted media connection.");
      }
      localWorker = worker;
      this.worker = worker;

      const keyProvider = new lk.ExternalE2EEKeyProvider();
      this.keyProvider = keyProvider;
      try {
        await keyProvider.setKey(mekCopy.buffer);
      } finally {
        mekCopy.fill(0);
        validMek.fill(0);
      }
      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }

      const audioProcessing = loadAudioProcessingPrefs();
      let relayRtcConfig: RTCConfiguration | undefined;
      if (params.relayOnly) {
        const turnOnly = filterTurnOnlyIceServers(params.relayIceServers);
        if (turnOnly.length === 0) {
          await cleanupLocal();
          failClosed(
            "Relayed federated call requires a TURN/TURNS relay server to protect your IP. Refusing direct connection.",
          );
        }
        relayRtcConfig = {
          iceTransportPolicy: "relay",
          iceServers: turnOnly,
        };
      }
      const roomOpts: Record<string, unknown> = {
        adaptiveStream: true,
        dynacast: true,
        autoSubscribe: false,
        e2ee: { keyProvider, worker },
        audioCaptureDefaults: {
          echoCancellation: audioProcessing.echoCancellation,
          noiseSuppression: audioProcessing.noiseSuppression,
          autoGainControl: audioProcessing.autoGainControl,
        },
      };
      if (relayRtcConfig) {
        roomOpts.rtcConfig = relayRtcConfig;
      }
      const room = new lk.Room(roomOpts);
      localRoom = room;
      this.room = room;

      const ev = lk.RoomEvent;
      room.on(ev.ParticipantConnected, () => this.syncParticipants());
      room.on(ev.ParticipantDisconnected, (p: LiveKitLikeParticipant) => {
        if (p?.identity) {
          this.speakingIds.delete(p.identity);
          this.screenWatchedMap.delete(p.identity);
          this.teardownParticipantAudio(p.identity);
        }
        this.syncParticipants();
      });
      room.on(ev.TrackSubscribed, (track: LiveKitLikeTrack) => {
        this.syncParticipants();
        if (track?.kind === "audio" && this.preferredOutput !== "Default") {
          this.scheduleOutputRoute(this.preferredOutput);
        }
      });
      room.on(ev.TrackUnsubscribed, () => this.syncParticipants());
      room.on(ev.TrackPublished, () => this.syncParticipants());
      room.on(ev.TrackUnpublished, () => this.syncParticipants());
      room.on(ev.TrackMuted, () => this.syncParticipants());
      room.on(ev.TrackUnmuted, () => this.syncParticipants());
      room.on(ev.LocalTrackPublished, () => this.syncParticipants());
      room.on(ev.LocalTrackUnpublished, () => this.syncParticipants());
      if (ev.ActiveSpeakersChanged) {
        room.on(ev.ActiveSpeakersChanged, (speakers: LiveKitLikeParticipant[]) => {
          this.speakingIds = new Set(
            Array.isArray(speakers) ? speakers.map((s) => s.identity).filter(Boolean) : [],
          );
          this.syncParticipants();
        });
      }
      if (ev.EncryptionError) {
        room.on(ev.EncryptionError, () => {
          if (this.connectGen !== myGen || this.room !== room) return;
          this.state.error =
            "A media encryption error occurred. Some participants may be using a mismatched key.";
          this.emit();
        });
      }
      if (ev.Reconnecting) {
        room.on(ev.Reconnecting, () => {
          if (this.connectGen !== myGen || this.room !== room) return;
          this.state.status = "reconnecting";
          this.emit();
        });
      }
      if (ev.Reconnected) {
        room.on(ev.Reconnected, () => {
          if (this.connectGen !== myGen || this.room !== room) return;
          this.state.status = "connected";
          this.state.error = null;
          this.syncParticipants();
        });
      }
      room.on(ev.Disconnected, () => {
        if (this.disconnectPromise || this.connectGen !== myGen || this.room !== room) return;
        this.connectGen += 1;
        void this.teardownRemoteAndLocal(false);
      });

      if (relayRtcConfig) {
        await room.connect(connectUrl, params.token, { rtcConfig: relayRtcConfig });
      } else {
        await room.connect(connectUrl, params.token);
      }
      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }

      await room.setE2EEEnabled(true);
      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }

      this.preferredOutput = params.preferredDevices?.output || "Default";
      if (params.preferredDevices) {
        const devices = await this.enumerateNavigatorDevicesFn();
        if (this.connectGen !== myGen) {
          await cleanupLocal();
          return;
        }
        const applyMatch = async (kind: MediaDeviceKind, pref?: string) => {
          if (!pref || pref === "Default") return;
          const match = devices.find(
            (d) => d.kind === kind && (d.deviceId === pref || d.label === pref),
          );
          if (match?.deviceId && (kind === "audioinput" || kind === "videoinput")) {
            await room.switchActiveDevice(kind, match.deviceId).catch(() => {});
          }
        };
        await applyMatch("audioinput", params.preferredDevices.input);
        await applyMatch("videoinput", params.preferredDevices.video);
      }
      if (this.preferredOutput !== "Default") {
        this.scheduleOutputRoute(this.preferredOutput);
      }

      await room.localParticipant.setMicrophoneEnabled(
        startMic,
        startMic ? audioProcessing : undefined,
      );
      if (startVideo) {
        await room.localParticipant.setCameraEnabled(true);
      }
      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }

      this.state.status = "connected";
      this.state.e2eeActive = true;
      this.syncParticipants();
    } catch (err) {
      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      await cleanupLocal();
      await this.cleanupResources();
      this.activeParams = null;
      this.activeRoomApi = null;
      this.state = {
        ...defaultState(),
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
      throw err;
    } finally {
      mekCopy.fill(0);
      if (params.mek instanceof Uint8Array) {
        params.mek.fill(0);
      }
    }
  }

  async joinVideoChannel(
    acc: AccountRuntimeState,
    channelId: string,
    title: string,
    options: {
      startWithVideo?: boolean;
      inputMode?: InputMode;
      preferredDevices?: PreferredMediaDevices;
    } = {},
  ): Promise<void> {
    const joined = await acc.client.joinChannel(channelId);
    await this.connect({
      mode: "channel",
      accountKey: acc.accountKey,
      channelId,
      title,
      serverUrl: acc.payload.server_url,
      caPem: acc.payload.ca_pem,
      livekitUrl: joined.livekit_url,
      token: joined.token,
      mek: joined.mek ?? null,
      startWithVideo: options.startWithVideo ?? false,
      inputMode: options.inputMode ?? "voice_activity",
      preferredDevices: options.preferredDevices,
      roomApi: {
        leaveChannel: (cid) => acc.client.leaveChannel(cid),
        startStream: (cid, opts) => acc.client.startStream(cid, opts),
        stopStream: (cid) => acc.client.stopStream(cid),
      },
    });
  }

  async joinDmCall(
    acc: AccountRuntimeState,
    dmId: string,
    callId: string,
    title: string,
    isVideo: boolean,
    options: {
      federatedJoin?: FederatedCallJoinInfo | null;
      inputMode?: InputMode;
      preferredDevices?: PreferredMediaDevices;
    } = {},
  ): Promise<void> {
    const joined = await acc.client.joinDmCall(dmId, {
      federatedJoin: options.federatedJoin ?? undefined,
    });
    await this.connect({
      mode: "dm_call",
      accountKey: acc.accountKey,
      channelId: dmId,
      dmId,
      callId,
      title,
      serverUrl: acc.payload.server_url,
      caPem: acc.payload.ca_pem,
      livekitUrl: joined.livekit_url,
      token: joined.token,
      mek: joined.mek ?? null,
      startWithVideo: isVideo,
      inputMode: options.inputMode ?? "voice_activity",
      isFederated: Boolean(joined.is_federated),
      relayOnly: Boolean(joined.relay_only),
      relayIceServers: Array.isArray(joined.relay_ice_servers)
        ? joined.relay_ice_servers.map((entry) => ({
            urls: entry.urls,
            ...(entry.username ? { username: entry.username } : {}),
            ...(entry.credential ? { credential: entry.credential } : {}),
          }))
        : undefined,
      preferredDevices: options.preferredDevices,
      roomApi: {
        endDmCall: (id, cid) => acc.client.endDmCall(id, cid),
        startStream: (cid, opts) => acc.client.startStream(cid, opts),
        stopStream: (cid) => acc.client.stopStream(cid),
      },
    });
  }

  async ringDmCall(
    acc: AccountRuntimeState,
    dmId: string,
    title: string,
    callType: "audio" | "video",
    options: {
      inputMode?: InputMode;
      preferredDevices?: PreferredMediaDevices;
    } = {},
  ): Promise<string> {
    const call = await acc.client.ringDmCall(dmId, callType);
    try {
      await this.joinDmCall(acc, dmId, call.call_id, title, callType === "video", options);
    } catch (err) {
      await acc.client.endDmCall(dmId, call.call_id).catch(() => {});
      throw err;
    }
    return call.call_id;
  }

  async acceptDmCall(
    acc: AccountRuntimeState,
    dmId: string,
    callId: string,
    title: string,
    isVideo: boolean,
    options: {
      inputMode?: InputMode;
      preferredDevices?: PreferredMediaDevices;
    } = {},
  ): Promise<void> {
    const accepted = await acc.client.acceptDmCall(dmId, callId);
    await this.joinDmCall(acc, dmId, callId, title, isVideo, {
      ...options,
      federatedJoin: accepted.federated_join,
    });
  }

  async declineDmCall(acc: AccountRuntimeState, dmId: string, callId: string): Promise<void> {
    await acc.client.declineDmCall(dmId, callId);
  }

  async endDmCall(acc: AccountRuntimeState, dmId: string, callId?: string): Promise<void> {
    if (this.activeParams?.dmId === dmId) {
      await this.disconnect();
      return;
    }
    await acc.client.endDmCall(dmId, callId);
  }

  private async teardownRemoteAndLocal(notifyApi: boolean): Promise<void> {
    const params = this.activeParams;
    const api = this.activeRoomApi;
    const hadStream = this.screenStreamRegistered;

    await this.stopScreenShareInternal(false);
    await this.cleanupResources();

    this.activeParams = null;
    this.activeRoomApi = null;
    this.screenStreamRegistered = false;
    this.speakingIds.clear();
    this.screenWatchedMap.clear();
    this.state = { ...defaultState(), inputMode: this.state.inputMode };
    this.emit();

    if (notifyApi && params && api) {
      if (hadStream && api.stopStream) {
        await api.stopStream(params.channelId).catch(() => {});
      }
      if (params.mode === "channel" && api.leaveChannel) {
        await api.leaveChannel(params.channelId).catch(() => {});
      } else if (params.mode === "dm_call" && params.dmId && api.endDmCall) {
        await api.endDmCall(params.dmId, params.callId ?? undefined).catch(() => {});
      }
    }
  }

  private async disconnectInternal(notifyApi: boolean, preserveGen?: number): Promise<void> {
    if (preserveGen === undefined) {
      this.connectGen += 1;
    }
    if (this.disconnectPromise) {
      await this.disconnectPromise;
      return;
    }
    this.disconnectPromise = this.teardownRemoteAndLocal(notifyApi).finally(() => {
      this.disconnectPromise = null;
    });
    await this.disconnectPromise;
  }

  async disconnect(): Promise<void> {
    await this.disconnectInternal(true);
  }

  async setMicEnabled(enabled: boolean): Promise<void> {
    this.state.micEnabled = enabled;
    if (this.room) {
      await this.room.localParticipant.setMicrophoneEnabled(
        enabled,
        enabled ? loadAudioProcessingPrefs() : undefined,
      );
      this.syncParticipants();
    } else {
      this.emit();
    }
  }

  async setCamEnabled(enabled: boolean): Promise<void> {
    this.state.camEnabled = enabled;
    if (this.room) {
      await this.room.localParticipant.setCameraEnabled(enabled);
      this.syncParticipants();
    } else {
      this.emit();
    }
  }

  setScreenPreset(preset: "720p30" | "1080p60"): void {
    this.state.screenPreset = preset;
    this.emit();
  }

  getActiveAppAudioTargetId(): string | undefined {
    return this.activeAppAudioTargetId;
  }

  async startScreenShare(options: ScreenShareOptions = {}): Promise<boolean> {
    if (!this.room || !this.activeParams) return false;
    const preset = options.preset ?? "720p30";
    const includeAudio = Boolean(options.includeAudio);
    const rawAppTarget =
      options.appAudioTargetId !== undefined
        ? options.appAudioTargetId
        : getPreferredAppAudioTargetId();
    const appAudioTargetId =
      typeof rawAppTarget === "string" && rawAppTarget.trim().length > 0
        ? rawAppTarget.trim()
        : null;
    const dims =
      preset === "1080p60"
        ? { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };

    // Acquire the new stream BEFORE stopping any existing share so cancelling preserves it.
    let stream: MediaStream;
    try {
      stream = await this.getDisplayMediaFn({
        video: dims,
        audio: includeAudio && !appAudioTargetId,
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "AbortError") {
        // User canceled picker cleanly.
        return false;
      }
      throw err;
    }

    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      return false;
    }
    const rawAudioTracks = stream.getAudioTracks();
    let audioTrack: MediaStreamTrack | null = null;
    let newLoopback: AppAudioLoopbackLike | null = null;
    if (appAudioTargetId) {
      for (const at of rawAudioTracks) {
        try {
          at.stop();
        } catch {
          // ignore
        }
      }
      // Attach per-app audio loopback track; fail gracefully to video-only on error.
      const candidateLoopback = this.createAppAudioLoopbackFn();
      try {
        audioTrack = await candidateLoopback.start(appAudioTargetId);
        newLoopback = candidateLoopback;
      } catch {
        await candidateLoopback.stop().catch(() => {});
        newLoopback = null;
        audioTrack = null;
      }
    } else if (includeAudio) {
      audioTrack = rawAudioTracks[0] ?? null;
      for (let i = 1; i < rawAudioTracks.length; i++) {
        try {
          rawAudioTracks[i].stop();
        } catch {
          // ignore
        }
      }
    } else {
      for (const at of rawAudioTracks) {
        try {
          at.stop();
        } catch {
          // ignore
        }
      }
    }

    let registeredNewStream = false;
    if (this.activeParams?.mode === "channel" && this.activeRoomApi?.startStream) {
      try {
        await this.activeRoomApi.startStream(this.activeParams.channelId, {
          streamType: "screen",
          preset,
          hasAudio: Boolean(audioTrack),
        });
        registeredNewStream = true;
      } catch (err) {
        if (newLoopback) {
          await newLoopback.stop().catch(() => {});
        }
        stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // ignore
          }
        });
        throw err;
      }
    }

    // Stop any previous local share only after replacement acquisition & startStream succeed.
    if (this.state.screenSharing || this.screenVideoTrack) {
      await this.stopScreenShareInternal(false);
    }
    if (registeredNewStream) {
      this.screenStreamRegistered = true;
    }

    this.screenStream = stream;
    this.screenVideoTrack = videoTrack;
    this.screenAudioTrack = audioTrack;
    this.appAudioLoopback = newLoopback;

    const screenSource = this.lk?.Track?.Source?.ScreenShare ?? "screen_share";
    const screenAudioSource = this.lk?.Track?.Source?.ScreenShareAudio ?? "screen_share_audio";
    try {
      await this.room.localParticipant.publishTrack(videoTrack, {
        source: screenSource,
      });
      if (audioTrack) {
        try {
          await this.room.localParticipant.publishTrack(audioTrack, {
            source: screenAudioSource,
          });
        } catch (audioErr) {
          if (newLoopback) {
            // Keep screen share alive video-only if loopback audio publication fails.
            await newLoopback.stop().catch(() => {});
            this.appAudioLoopback = null;
            this.screenAudioTrack = null;
          } else {
            throw audioErr;
          }
        }
      }
    } catch (err) {
      await this.stopScreenShareInternal(true);
      throw err;
    }

    const onEnded = () => {
      if (this.screenVideoTrack === videoTrack) {
        void this.stopScreenShare();
      }
    };
    this.screenEndedHandler = onEnded;
    videoTrack.addEventListener("ended", onEnded);

    this.state.screenSharing = true;
    this.state.screenPreset = preset;
    this.activeAppAudioTargetId = options.appAudioTargetId;
    this.syncParticipants();
    return true;
  }

  private async stopScreenShareInternal(notifyStopApi: boolean): Promise<void> {
    const vTrack = this.screenVideoTrack;
    const aTrack = this.screenAudioTrack;
    const loopback = this.appAudioLoopback;
    const stream = this.screenStream;
    const endedHandler = this.screenEndedHandler;
    this.screenVideoTrack = null;
    this.screenAudioTrack = null;
    this.appAudioLoopback = null;
    this.screenStream = null;
    this.screenEndedHandler = null;
    this.activeAppAudioTargetId = undefined;

    if (vTrack && endedHandler && typeof vTrack.removeEventListener === "function") {
      try {
        vTrack.removeEventListener("ended", endedHandler);
      } catch {
        // ignore
      }
    }

    if (this.room) {
      if (vTrack) {
        await this.room.localParticipant.unpublishTrack(vTrack, true).catch(() => {});
      }
      if (aTrack) {
        await this.room.localParticipant.unpublishTrack(aTrack, true).catch(() => {});
      }
    }
    if (loopback) {
      await loopback.stop().catch(() => {});
    }
    await this.stopAppAudioCaptureFn().catch(() => {});
    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
    }
    this.state.screenSharing = false;
    if (notifyStopApi && this.screenStreamRegistered && this.activeParams && this.activeRoomApi?.stopStream) {
      this.screenStreamRegistered = false;
      await this.activeRoomApi.stopStream(this.activeParams.channelId).catch(() => {});
    }
  }

  async stopScreenShare(): Promise<void> {
    await this.stopScreenShareInternal(true);
    if (this.room) {
      this.syncParticipants();
    } else {
      this.emit();
    }
  }

  setParticipantVolume(identity: string, volume: number): void {
    const clamped = clampVolume(volume);
    this.participantVolumes.set(identity, clamped);
    if (this.room) {
      this.syncParticipants();
    } else {
      this.state.participants = this.state.participants.map((p) =>
        p.identity === identity ? { ...p, volume: clamped } : p,
      );
      this.emit();
    }
  }

  setParticipantMuted(identity: string, muted: boolean): void {
    this.participantLocalMuted.set(identity, Boolean(muted));
    if (this.room) {
      this.syncParticipants();
    } else {
      this.state.participants = this.state.participants.map((p) =>
        p.identity === identity ? { ...p, localMuted: Boolean(muted) } : p,
      );
      this.emit();
    }
  }

  setScreenWatched(identity: string, watched: boolean): void {
    this.screenWatchedMap.set(identity, Boolean(watched));
    if (!watched && this.state.spotlightIdentity === identity) {
      this.state.spotlightIdentity = null;
    }
    if (this.room) {
      this.syncParticipants();
    } else {
      this.emit();
    }
  }

  setDeafened(deafened: boolean): void {
    this.state.deafened = Boolean(deafened);
    this.syncRemoteAudioPipelines();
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
    const kp = this.keyProvider;
    const copy = new Uint8Array(32);
    try {
      if (!kp) return;
      copy.set(newMek);
      await kp.setKey(copy.buffer);
    } finally {
      copy.fill(0);
      newMek.fill(0);
    }
  }

  async switchInputDevice(deviceId: string, _label?: string): Promise<void> {
    if (!this.room || !deviceId) return;
    const target = deviceId === "Default" ? "default" : deviceId;
    await this.room.switchActiveDevice("audioinput", target);
  }

  async switchOutputDevice(deviceId: string, _label?: string): Promise<void> {
    const target = deviceId || "Default";
    this.preferredOutput = target;
    this.applySinkId(target);
    if (this.room) {
      await this.room
        .switchActiveDevice("audiooutput", target === "Default" ? "default" : target)
        .catch(() => {});
    }
    if (target !== "Default") {
      await this.audioOutputOps.applyOutput(target);
    }
  }

  async switchVideoDevice(deviceId: string, _label?: string): Promise<void> {
    if (!this.room || !deviceId) return;
    const target = deviceId === "Default" ? "default" : deviceId;
    await this.room.switchActiveDevice("videoinput", target);
  }

  async enumerateDevices(): Promise<MediaDeviceListDto> {
    const [navDevices, nativeOutputs] = await Promise.all([
      this.enumerateNavigatorDevicesFn(),
      this.audioOutputOps.listOutputs().catch(() => [] as OutputDeviceDto[]),
    ]);
    const audioInputs: MediaDeviceOption[] = [];
    const audioOutputs: MediaDeviceOption[] = [];
    const videoInputs: MediaDeviceOption[] = [];
    for (const d of navDevices) {
      if (d.kind === "audioinput") {
        audioInputs.push({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${audioInputs.length + 1}`,
          kind: "audioinput",
        });
      } else if (d.kind === "audiooutput") {
        audioOutputs.push({
          deviceId: d.deviceId,
          label: d.label || `Speaker ${audioOutputs.length + 1}`,
          kind: "audiooutput",
        });
      } else if (d.kind === "videoinput") {
        videoInputs.push({
          deviceId: d.deviceId,
          label: d.label || `Camera ${videoInputs.length + 1}`,
          kind: "videoinput",
        });
      }
    }
    for (const out of nativeOutputs) {
      if (!audioOutputs.some((e) => e.deviceId === out.id || e.label === out.label)) {
        audioOutputs.push({
          deviceId: out.id,
          label: out.label,
          kind: "audiooutput",
        });
      }
    }
    return { audioInputs, audioOutputs, videoInputs };
  }

  private async cleanupResources(): Promise<void> {
    if (this.outputRouteTimer !== null) {
      clearTimeout(this.outputRouteTimer);
      this.outputRouteTimer = null;
    }
    if (this.appAudioLoopback) {
      const lb = this.appAudioLoopback;
      this.appAudioLoopback = null;
      await lb.stop().catch(() => {});
    }
    await this.stopAppAudioCaptureFn().catch(() => {});
    for (const id of [...this.audioPipelines.keys()]) {
      this.teardownAudioPipeline(id);
    }
    this.closeSharedAudioContext();
    if (this.room) {
      try {
        await this.room.disconnect();
      } catch {
        // ignore
      }
      this.room = null;
    }
    this.keyProvider = null;
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
    if (this.proxyId) {
      const pid = this.proxyId;
      this.proxyId = null;
      await this.proxyOps.stopWss(pid).catch(() => {});
    }
  }
}
