import { Channel, invoke } from "@tauri-apps/api/core";
import type { FederatedCallJoinInfo } from "@campfire/sdk/browser";
import type { AccountRuntimeState } from "./accountManager";
import { INITIAL_MEDIA_STATE, type AudioProfile, type InputMode, type MediaState, type ParticipantTile } from "../types.ts";
import {
  AppAudioLoopbackTrack,
  getPreferredAppAudioTargetId,
  selectAudioTransportBackend,
  stopAppAudioCapture,
  type NativeAudioDeviceListDto,
  type NativeAudioEngineStatusDto,
  type NativeAudioEventDto,
  type NativeAudioParticipantDto,
} from "./nativeMediaBridge.ts";
import {
  NativeVideoFramePump,
  computeEvenScaledDimensions,
  decodeCfvfFrame,
  type DecodedCfvfFrame,
  type NativeVideoKind,
} from "../utils/nativeVideoFrame.ts";

function localBytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export interface PreferredMediaDevices {
  input?: string;
  output?: string;
  video?: string;
}

export interface ScreenShareOptions {
  preset?: "720p30" | "1080p60";
  includeAudio?: boolean;
  appAudioTargetId?: string;
  contentHint?: "detail" | "motion";
  sourceId?: string;
}

export function selectPreferredVideoCodec(
  platform: string,
  availableCodecs?: readonly string[],
): "h264" | "vp8" {
  const normPlatform = (platform || "").trim().toLowerCase();
  const normalized = (availableCodecs ?? [])
    .map((c) => c.trim().toLowerCase())
    .filter((c): c is "h264" | "vp8" => c === "h264" || c === "vp8");
  const hasList = normalized.length > 0;
  const preferH264 = normPlatform === "windows" || normPlatform === "macos";
  if (preferH264) {
    if (hasList && !normalized.includes("h264") && normalized.includes("vp8")) {
      return "vp8";
    }
    return "h264";
  }
  if (hasList && !normalized.includes("vp8") && normalized.includes("h264")) {
    return "h264";
  }
  return "vp8";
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
  refreshJoin?: () => Promise<{ livekitUrl: string; token: string }>;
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
  preferNativeAudio?: boolean;
  audioProfile?: AudioProfile;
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
  setVisibleCameraTiles?(visible: Map<string, { width: number; height: number }> | Set<string> | null): void;
  getSpeakingIds?(): Set<string>;
  onSpeakingChange?(listener: (ids: Set<string>) => void): () => void;
  onNativeVideoFrame?(
    identity: string,
    kind: NativeVideoKind,
    listener: (frame: DecodedCfvfFrame) => void,
  ): () => void;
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
  videoTrack?: LiveKitLikeTrack | null;
  isMuted?: boolean;
  isSubscribed?: boolean;
  setSubscribed?: (subscribed: boolean) => void;
  setVideoDimensions?: (dims: { width: number; height: number }) => void;
}

export interface LiveKitLikeParticipant {
  identity: string;
  name?: string;
  isMicrophoneEnabled?: boolean;
  isCameraEnabled?: boolean;
  isScreenShareEnabled?: boolean;
  trackPublications: Map<string, LiveKitLikePublication>;
  getTrackPublication?: (source: string) => LiveKitLikePublication | undefined;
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
  state?: string;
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
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  enumerateNavigatorDevices?: () => Promise<MediaDeviceInfo[]>;
  createWorker?: () => Worker | null | Promise<Worker | null>;
  createAudioContext?: () => AudioContext | null;
  createAudioElement?: () => HTMLAudioElement | null;
  createAppAudioLoopback?: () => AppAudioLoopbackLike;
  stopAppAudioCapture?: () => Promise<void>;
  getPlatform?: () => Promise<string>;
  invokeFn?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  createChannel?: <T>() => { onmessage: (msg: T) => void };
  getNativeAudioStatus?: () => Promise<NativeAudioEngineStatusDto | null>;
  warmWebRtc?: () => void;
  warmMicCapture?: (audioProcessing: AudioProcessingPrefs) => Promise<MediaStream | null>;
  pushRawVideoFrame?: (
    kind: NativeVideoKind,
    bytes: Uint8Array,
    width: number,
    height: number,
  ) => Promise<void>;
}

interface RemoteAudioPipeline {
  trackId: string;
  source: MediaStreamAudioSourceNode | null;
  gain: GainNode | null;
  el: HTMLAudioElement | null;
  anchorEl: HTMLAudioElement | null;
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

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
}

export function formatMediaConnectError(
  err: unknown,
  params: Pick<MediaConnectParams, "serverUrl" | "livekitUrl">,
): string {
  const raw = err instanceof Error ? err.message : String(err);
  let safeLkUrl = "";
  let lkHost = "";
  try {
    const u = new URL(params.livekitUrl);
    safeLkUrl = `${u.protocol}//${u.host}${u.pathname}`;
    lkHost = u.hostname;
  } catch {
    safeLkUrl = "";
  }
  let safeServerOrigin = "";
  let serverHost = "";
  try {
    const s = new URL(params.serverUrl);
    safeServerOrigin = `${s.protocol}//${s.host}`;
    serverHost = s.hostname;
  } catch {
    safeServerOrigin = "";
  }

  if (lkHost && serverHost && isLoopbackHost(lkHost) && !isLoopbackHost(serverHost)) {
    return `${raw} (Server returned LiveKit URL "${safeLkUrl}" for remote server "${safeServerOrigin}" — set CAMPFIRE_LIVEKIT_PUBLIC_URL to your server's public wss:// URL in the server .env.)`;
  }
  if (/could not establish pc connection/i.test(raw)) {
    return `Could not establish WebRTC media connection (${raw}). Signaling connected, so verify LiveKit media ports 7882/udp and 7881/tcp are open on the server and rtc.use_external_ip in livekit.yaml matches your network (false for LAN/Tailscale, true for public VPS).`;
  }
  if (
    /signal connection|websocket|server was not reachable/i.test(raw) &&
    safeLkUrl &&
    !raw.includes(safeLkUrl)
  ) {
    return `${raw} (${safeLkUrl})`;
  }
  return raw;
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

const GENERIC_AUDIO_ALIAS_NAMES = new Set([
  "default",
  "communications",
  "default audio device",
  "system default",
]);

const NON_ENDPOINT_AUDIO_LABEL_SUBSTRINGS = [
  "discard all samples",
  "rate converter plugin",
  "plugin using ",
  "plugin for channel ",
  "pipewire sound server",
  "pulseaudio sound server",
  "currently pipewire media server",
  "jack audio connection kit",
  "open sound system",
];

const REJECTED_ALSA_DEVICE_PREFIXES = new Set([
  "null",
  "default",
  "pipewire",
  "pulse",
  "jack",
  "oss",
  "lavrate",
  "samplerate",
  "speexrate",
  "speex",
  "upmix",
  "vdownmix",
  "dmix",
  "dsnoop",
  "dshare",
  "usbstream",
  "surround21",
  "surround40",
  "surround41",
  "surround50",
  "surround51",
  "surround71",
  "a52",
  "dca",
  "ladspa",
]);

export function isNonEndpointAudioDevice(deviceId: string, label: string): boolean {
  const id = (deviceId ?? "").trim();
  const lbl = (label ?? "").trim();
  if (!id && !lbl) return true;

  const idLower = id.toLowerCase();
  const lblLower = lbl.toLowerCase();

  if (GENERIC_AUDIO_ALIAS_NAMES.has(idLower) || GENERIC_AUDIO_ALIAS_NAMES.has(lblLower)) {
    return true;
  }

  if (
    idLower.endsWith(".monitor") ||
    idLower === "auto_null" ||
    lblLower.startsWith("monitor of ") ||
    lblLower === "dummy output" ||
    lblLower === "dummy input"
  ) {
    return true;
  }

  if (
    lblLower.startsWith("default alsa ") ||
    NON_ENDPOINT_AUDIO_LABEL_SUBSTRINGS.some((s) => lblLower.includes(s))
  ) {
    return true;
  }

  const colonIdx = idLower.indexOf(":");
  const prefix = colonIdx >= 0 ? idLower.slice(0, colonIdx) : idLower;
  if (colonIdx >= 0 && REJECTED_ALSA_DEVICE_PREFIXES.has(prefix)) {
    return true;
  }
  if (colonIdx < 0 && REJECTED_ALSA_DEVICE_PREFIXES.has(idLower)) {
    return true;
  }

  return false;
}

function pushUniqueDeviceOption(list: MediaDeviceOption[], option: MediaDeviceOption): void {
  const id = option.deviceId.trim();
  const lbl = option.label.trim();
  if (!id || !lbl) return;
  const lblLower = lbl.toLowerCase();
  if (list.some((e) => e.deviceId.trim() === id || e.label.trim().toLowerCase() === lblLower)) {
    return;
  }
  list.push({ ...option, deviceId: id, label: lbl });
}

export function buildEnumeratedMediaDevices(params: {
  navDevices: ReadonlyArray<Pick<MediaDeviceInfo, "deviceId" | "label" | "kind">>;
  nativeOutputs: ReadonlyArray<OutputDeviceDto>;
  nativeAudioDevices: NativeAudioDeviceListDto | null;
}): MediaDeviceListDto {
  const { navDevices, nativeOutputs, nativeAudioDevices } = params;

  const filteredNativeInputs = (nativeAudioDevices?.inputs ?? []).filter(
    (d) => d.id?.trim() && d.label?.trim() && !isNonEndpointAudioDevice(d.id, d.label),
  );
  const filteredNativeOutputs = [
    ...nativeOutputs.filter(
      (d) => d.id?.trim() && d.label?.trim() && !isNonEndpointAudioDevice(d.id, d.label),
    ),
    ...(nativeAudioDevices?.outputs ?? []).filter(
      (d) => d.id?.trim() && d.label?.trim() && !isNonEndpointAudioDevice(d.id, d.label),
    ),
  ];

  const labelledNavInputs = navDevices.filter(
    (d) =>
      d.kind === "audioinput" &&
      Boolean(d.label?.trim()) &&
      !isNonEndpointAudioDevice(d.deviceId, d.label),
  );
  const labelledNavOutputs = navDevices.filter(
    (d) =>
      d.kind === "audiooutput" &&
      Boolean(d.label?.trim()) &&
      !isNonEndpointAudioDevice(d.deviceId, d.label),
  );

  const hasLabelledInputs = filteredNativeInputs.length > 0 || labelledNavInputs.length > 0;
  const hasLabelledOutputs = filteredNativeOutputs.length > 0 || labelledNavOutputs.length > 0;

  const audioInputs: MediaDeviceOption[] = [];
  const audioOutputs: MediaDeviceOption[] = [];
  const videoInputs: MediaDeviceOption[] = [];

  for (const inp of filteredNativeInputs) {
    pushUniqueDeviceOption(audioInputs, {
      deviceId: inp.id,
      label: inp.label,
      kind: "audioinput",
    });
  }
  for (const out of filteredNativeOutputs) {
    pushUniqueDeviceOption(audioOutputs, {
      deviceId: out.id,
      label: out.label,
      kind: "audiooutput",
    });
  }

  let unlabelledMicIdx = 0;
  let unlabelledSpkIdx = 0;
  let unlabelledCamIdx = 0;
  const hasRealVideo = navDevices.some(
    (d) =>
      d.kind === "videoinput" &&
      d.deviceId?.trim() &&
      d.deviceId.trim().toLowerCase() !== "default" &&
      d.label?.trim().toLowerCase() !== "default",
  );

  for (const d of navDevices) {
    const rawId = d.deviceId?.trim() ?? "";
    const rawLabel = d.label?.trim() ?? "";
    if (d.kind === "audioinput") {
      if (rawLabel) {
        if (!isNonEndpointAudioDevice(rawId, rawLabel)) {
          pushUniqueDeviceOption(audioInputs, {
            deviceId: rawId || rawLabel,
            label: rawLabel,
            kind: "audioinput",
          });
        }
      } else if (!hasLabelledInputs && rawId && !isNonEndpointAudioDevice(rawId, rawLabel)) {
        unlabelledMicIdx += 1;
        pushUniqueDeviceOption(audioInputs, {
          deviceId: rawId,
          label: `Microphone ${unlabelledMicIdx}`,
          kind: "audioinput",
        });
      }
    } else if (d.kind === "audiooutput") {
      if (rawLabel) {
        if (!isNonEndpointAudioDevice(rawId, rawLabel)) {
          pushUniqueDeviceOption(audioOutputs, {
            deviceId: rawId || rawLabel,
            label: rawLabel,
            kind: "audiooutput",
          });
        }
      } else if (!hasLabelledOutputs && rawId && !isNonEndpointAudioDevice(rawId, rawLabel)) {
        unlabelledSpkIdx += 1;
        pushUniqueDeviceOption(audioOutputs, {
          deviceId: rawId,
          label: `Speaker ${unlabelledSpkIdx}`,
          kind: "audiooutput",
        });
      }
    } else if (d.kind === "videoinput") {
      if (
        hasRealVideo &&
        (rawId.toLowerCase() === "default" || rawLabel.toLowerCase() === "default")
      ) {
        continue;
      }
      if (!rawId && !rawLabel) continue;
      unlabelledCamIdx += rawLabel ? 0 : 1;
      pushUniqueDeviceOption(videoInputs, {
        deviceId: rawId || rawLabel,
        label: rawLabel || `Camera ${unlabelledCamIdx}`,
        kind: "videoinput",
      });
    }
  }

  return { audioInputs, audioOutputs, videoInputs };
}

function defaultState(): MediaState {
  return { ...INITIAL_MEDIA_STATE, participants: [] };
}

export class LiveKitJsMediaTransport implements MediaTransport {
  private readonly lkLoader: () => Promise<LiveKitLikeModule>;
  private readonly proxyOps: ProxyOps;
  private readonly audioOutputOps: AudioOutputOps;
  private readonly getDisplayMediaFn: (constraints: DisplayMediaStreamOptions) => Promise<MediaStream>;
  private readonly getUserMediaFn: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  private readonly enumerateNavigatorDevicesFn: () => Promise<MediaDeviceInfo[]>;
  private readonly createWorkerFn: () => Worker | null | Promise<Worker | null>;
  private readonly createAudioContextFn: () => AudioContext | null;
  private readonly createAudioElementFn: () => HTMLAudioElement | null;
  private readonly createAppAudioLoopbackFn: () => AppAudioLoopbackLike;
  private readonly stopAppAudioCaptureFn: () => Promise<void>;
  private readonly getPlatformFn: () => Promise<string>;
  private readonly invokeFn: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  private readonly createChannelFn: <T>() => { onmessage: (msg: T) => void };
  private readonly getNativeAudioStatusFn: () => Promise<NativeAudioEngineStatusDto | null>;
  private readonly warmWebRtcFn: () => void;
  private readonly warmMicCaptureFn: (audioProcessing: AudioProcessingPrefs) => Promise<MediaStream | null>;
  private readonly pushRawVideoFrameFn: (
    kind: NativeVideoKind,
    bytes: Uint8Array,
    width: number,
    height: number,
  ) => Promise<void>;

  private lk: LiveKitLikeModule | null = null;
  private lkPromise: Promise<LiveKitLikeModule> | null = null;
  private platformPromise: Promise<string> | null = null;
  private nativeAudioStatusPromise: Promise<NativeAudioEngineStatusDto | null> | null = null;
  private webRtcWarmed = false;
  private nativeHandoffInFlight = false;
  private room: LiveKitLikeRoom | null = null;
  private nativeAudioActive = false;
  private nativeVideoSupported = false;
  private isLinuxPlatform = false;
  private nativeCamStream: MediaStream | null = null;
  private nativeCamTrack: MediaStreamTrack | null = null;
  private nativeCamPump: NativeVideoFramePump | null = null;
  private nativeScreenPump: NativeVideoFramePump | null = null;
  private nativeVideoListeners = new Map<string, Set<(frame: DecodedCfvfFrame) => void>>();
  private nativeHandoffParams: MediaConnectParams | null = null;
  private nativeHandoffMek: Uint8Array | null = null;
  private keyProvider: { setKey(key: ArrayBufferLike): Promise<void> } | null = null;
  private worker: Worker | null = null;
  private proxyId: string | null = null;
  private activeParams: MediaConnectParams | null = null;
  private activeRoomApi: MediaRoomApi | null = null;
  private screenStream: MediaStream | null = null;
  private screenVideoTrack: MediaStreamTrack | null = null;
  private screenAudioTrack: MediaStreamTrack | null = null;
  private previewVideoTrack: MediaStreamTrack | null = null;
  private lastLocalVideoTrack: MediaStreamTrack | null = null;
  private preferredVideo = "Default";
  private appAudioLoopback: AppAudioLoopbackLike | null = null;
  private activeAppAudioTargetId: string | undefined = undefined;
  private screenEndedHandler: (() => void) | null = null;
  private screenStreamRegistered = false;
  private preferredOutput = "Default";
  private lastEnumeratedDevices: MediaDeviceListDto | null = null;
  private preferredVideoCodec: "h264" | "vp8" = "vp8";
  private state: MediaState = defaultState();
  private listeners = new Set<(state: MediaState) => void>();

  private speakingIds = new Set<string>();
  private speakingListeners = new Set<(ids: Set<string>) => void>();
  private speakingRafId: number | null = null;
  private visibleCameraIdentities: Set<string> | null = null;
  private visibleCameraSizes = new Map<string, { width: number; height: number }>();
  private lastNativeVisibleCamerasKey: string | null = null;
  private nativeScreenAudioActive = false;
  private nativeDirectScreenActive = false;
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
    this.getUserMediaFn =
      deps.getUserMedia ??
      ((constraints) => {
        if (!navigator?.mediaDevices?.getUserMedia) {
          return Promise.reject(new Error("Camera access is unavailable in this environment."));
        }
        return navigator.mediaDevices.getUserMedia(constraints);
      });
    this.enumerateNavigatorDevicesFn =
      deps.enumerateNavigatorDevices ??
      (() => {
        if (!navigator?.mediaDevices?.enumerateDevices) return Promise.resolve([]);
        return navigator.mediaDevices.enumerateDevices().catch(() => []);
      });
    this.createWorkerFn =
      deps.createWorker ??
      (async () => {
        if (typeof Worker === "undefined") return null;
        const mod = await import("livekit-client/e2ee-worker?worker");
        const WorkerCtor = mod.default;
        return new WorkerCtor();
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
          return new Ctor({ latencyHint: "interactive", sampleRate: 48000 });
        } catch {
          try {
            return new Ctor();
          } catch {
            return null;
          }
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
    this.getPlatformFn =
      deps.getPlatform ??
      (async () => {
        if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
          try {
            const caps = await invoke<{ platform?: string }>("media_native_capabilities");
            return String(caps?.platform || "linux").toLowerCase();
          } catch {
            return "linux";
          }
        }
        return "linux";
      });
    this.invokeFn = deps.invokeFn ?? (<T>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args));
    this.createChannelFn =
      deps.createChannel ??
      (<T>() => new Channel<T>() as unknown as { onmessage: (msg: T) => void });
    this.getNativeAudioStatusFn =
      deps.getNativeAudioStatus ??
      (async () => {
        if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
          return null;
        }
        try {
          return await this.invokeFn<NativeAudioEngineStatusDto>("media_native_audio_status");
        } catch {
          return null;
        }
      });
    this.warmWebRtcFn =
      deps.warmWebRtc ??
      (() => {
        if (typeof RTCPeerConnection !== "function") return;
        try {
          const pc = new RTCPeerConnection();
          void pc
            .createOffer()
            .catch(() => {})
            .finally(() => {
              try {
                pc.close();
              } catch {
                // ignore
              }
            });
        } catch {
          // ignore
        }
      });
    this.warmMicCaptureFn =
      deps.warmMicCapture ??
      (async (audioProcessing: AudioProcessingPrefs) => {
        if (typeof navigator === "undefined" || typeof navigator.mediaDevices?.getUserMedia !== "function") {
          return null;
        }
        try {
          return await navigator.mediaDevices.getUserMedia({ audio: audioProcessing, video: false });
        } catch {
          return null;
        }
      });
    this.pushRawVideoFrameFn =
      deps.pushRawVideoFrame ??
      (async (kind: NativeVideoKind, bytes: Uint8Array, width: number, height: number) => {
        await invoke("media_native_video_push_frame", bytes, {
          headers: {
            "x-cf-video-kind": kind,
            "x-cf-width": String(width),
            "x-cf-height": String(height),
          },
        });
      });
  }

  private loadLiveKit(): Promise<LiveKitLikeModule> {
    if (!this.lkPromise) {
      this.lkPromise = this.lkLoader().catch((err) => {
        this.lkPromise = null;
        throw err;
      });
    }
    return this.lkPromise;
  }

  private getCachedPlatform(): Promise<string> {
    if (!this.platformPromise) {
      this.platformPromise = this.getPlatformFn().catch(() => "linux");
    }
    return this.platformPromise;
  }

  private getCachedNativeAudioStatus(): Promise<NativeAudioEngineStatusDto | null> {
    if (!this.nativeAudioStatusPromise) {
      this.nativeAudioStatusPromise = this.getNativeAudioStatusFn()
        .then((res) => {
          if (res === null) {
            this.nativeAudioStatusPromise = null;
          }
          return res;
        })
        .catch(() => {
          this.nativeAudioStatusPromise = null;
          return null;
        });
    }
    return this.nativeAudioStatusPromise;
  }

  private warmWebRtcPipeline(): void {
    if (this.webRtcWarmed) return;
    this.webRtcWarmed = true;
    this.warmWebRtcFn();
  }

  prewarm(): void {
    void this.loadLiveKit().catch(() => {});
    void this.getCachedPlatform().catch(() => {});
    void this.getCachedNativeAudioStatus().catch(() => {});
    this.warmWebRtcPipeline();
  }

  private applyNativeParticipantSnapshot(participants: NativeAudioParticipantDto[]): void {
    this.state.participants = participants.map((p) => ({
      identity: p.identity,
      name: p.name || p.identity,
      isLocal: p.is_local,
      isSpeaking: this.speakingIds.has(p.identity) || p.speaking,
      muted: p.is_local ? !this.state.micEnabled : p.muted,
      camEnabled: p.is_local ? this.state.camEnabled : p.has_video,
      screenSharing: p.is_local ? this.state.screenSharing : p.has_screen_share,
      screenWatched: p.is_local
        ? this.state.screenSharing
        : p.has_screen_share
          ? (this.screenWatchedMap.get(p.identity) ?? false)
          : false,
      volume: clampVolume(this.participantVolumes.get(p.identity) ?? 1),
      localMuted: this.participantLocalMuted.get(p.identity) ?? false,
      videoTrack: p.is_local && this.state.camEnabled ? this.nativeCamTrack : null,
      screenTrack: p.is_local && this.state.screenSharing ? this.screenVideoTrack : null,
      audioTrack: null,
      screenAudioTrack: null,
    }));
  }

  onNativeVideoFrame(
    identity: string,
    kind: NativeVideoKind,
    listener: (frame: DecodedCfvfFrame) => void,
  ): () => void {
    const key = `${identity}:${kind}`;
    let set = this.nativeVideoListeners.get(key);
    if (!set) {
      set = new Set();
      this.nativeVideoListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      const cur = this.nativeVideoListeners.get(key);
      if (!cur) return;
      cur.delete(listener);
      if (cur.size === 0) {
        this.nativeVideoListeners.delete(key);
      }
    };
  }

  private async stopNativeCameraLocal(notifyRust: boolean): Promise<void> {
    const pump = this.nativeCamPump;
    this.nativeCamPump = null;
    if (pump) {
      pump.stop();
    }
    const stream = this.nativeCamStream;
    const track = this.nativeCamTrack;
    this.nativeCamStream = null;
    this.nativeCamTrack = null;
    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
    } else if (track) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    if (notifyRust && this.nativeAudioActive) {
      await this.invokeFn("media_native_video_stop", { kind: "camera" }).catch(() => {});
    }
  }

  private clearNativeHandoff(): void {
    if (this.nativeHandoffMek) {
      this.nativeHandoffMek.fill(0);
      this.nativeHandoffMek = null;
    }
    this.nativeHandoffParams = null;
  }

  private async handoffNativeToJs(
    opts: { startWithVideo: boolean; preserveScreenWatched?: boolean } = { startWithVideo: false },
  ): Promise<boolean> {
    if (this.nativeHandoffInFlight) {
      return false;
    }
    if (!this.nativeAudioActive || !this.nativeHandoffParams || !this.nativeHandoffMek) {
      return false;
    }
    this.nativeHandoffInFlight = true;
    try {
      const snapParams = this.nativeHandoffParams;
      const mekCopy = new Uint8Array(this.nativeHandoffMek);
      const currentMic = this.state.micEnabled;
      const currentDeafened = this.state.deafened;
      const savedWatched = opts.preserveScreenWatched ? new Map(this.screenWatchedMap) : null;
      const refreshed = await snapParams.roomApi?.refreshJoin?.().catch(() => null);
      const nextGen = ++this.connectGen;
      await this.disconnectInternal(false, nextGen);
      await this.connect({
        ...snapParams,
        livekitUrl: refreshed?.livekitUrl || snapParams.livekitUrl,
        token: refreshed?.token || snapParams.token,
        preferNativeAudio: false,
        startWithVideo: opts.startWithVideo,
        startMicEnabled: currentMic,
        mek: mekCopy,
      });
      if (savedWatched && savedWatched.size > 0) {
        for (const [id, watched] of savedWatched.entries()) {
          this.screenWatchedMap.set(id, watched);
        }
        if (this.room) {
          this.syncParticipants();
        }
      }
      if (currentDeafened) {
        this.setDeafened(true);
      }
      return true;
    } finally {
      this.nativeHandoffInFlight = false;
    }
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
      for (const el of [pipe.el, pipe.anchorEl]) {
        const elAny = el as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
        if (elAny && typeof elAny.setSinkId === "function") {
          void elAny.setSinkId(sinkId).catch(() => {});
        }
      }
    }
  }

  private applyOutputRouteOnce(labelOrId?: string): void {
    const target = labelOrId ?? this.preferredOutput;
    this.applySinkId(target);
    if (!target || target === "Default") return;
    void this.audioOutputOps.applyOutput(target);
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
        let anchorEl: HTMLAudioElement | null = null;
        try {
          const candidate = this.createAudioElementFn();
          if (candidate) {
            candidate.srcObject = stream;
            candidate.muted = true;
            candidate.volume = 0;
            const anchorAny = candidate as HTMLAudioElement & {
              setSinkId?: (id: string) => Promise<void>;
            };
            if (typeof anchorAny.setSinkId === "function") {
              const sinkId = this.preferredOutput === "Default" ? "" : this.preferredOutput;
              void anchorAny.setSinkId(sinkId).catch(() => {});
            }
            void candidate.play?.().catch(() => {});
            anchorEl = candidate;
          }
        } catch {
          anchorEl = null;
        }
        this.audioPipelines.set(key, {
          trackId: track.id,
          source,
          gain,
          el: null,
          anchorEl,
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
          anchorEl: null,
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
    if (pipe.anchorEl) {
      try {
        pipe.anchorEl.pause?.();
        pipe.anchorEl.srcObject = null;
      } catch {
        // ignore
      }
    }
  }

  private teardownParticipantAudio(identity: string): void {
    this.teardownAudioPipeline(`${identity}:mic`);
    this.teardownAudioPipeline(`${identity}:screen`);
  }

  private shouldSubscribeCamera(identity: string): boolean {
    if (this.visibleCameraIdentities === null) return true;
    if (this.state.spotlightIdentity === identity) return true;
    return this.visibleCameraIdentities.has(identity);
  }

  private syncCameraSubscriptions(): void {
    if (this.nativeAudioActive && this.nativeVideoSupported) {
      let nextIds: string[] | null = null;
      if (this.visibleCameraIdentities !== null) {
        const merged = new Set(this.visibleCameraIdentities);
        if (this.state.spotlightIdentity) {
          merged.add(this.state.spotlightIdentity);
        }
        nextIds = [...merged].sort();
      }
      const nextKey = nextIds === null ? "__ALL__" : nextIds.join("\0");
      if (nextKey !== this.lastNativeVisibleCamerasKey) {
        this.lastNativeVisibleCamerasKey = nextKey;
        void this.invokeFn("media_native_video_sync_visible_cameras", {
          identities: nextIds,
        }).catch(() => {});
      }
      return;
    }
    if (!this.room) return;
    for (const p of this.room.remoteParticipants.values()) {
      const shouldSub = this.shouldSubscribeCamera(p.identity);
      const dims = this.visibleCameraSizes.get(p.identity);
      for (const pub of p.trackPublications.values()) {
        if (pub.kind === "video" && isCameraSource(pub.source, this.lk)) {
          if (typeof pub.setSubscribed === "function" && pub.isSubscribed !== shouldSub) {
            try {
              pub.setSubscribed(shouldSub);
            } catch {
              // ignore
            }
          }
          if (shouldSub && dims && dims.width > 0 && dims.height > 0) {
            try {
              pub.setVideoDimensions?.(dims);
            } catch {
              // ignore
            }
          }
        }
      }
    }
  }

  setVisibleCameraTiles(
    visible: Map<string, { width: number; height: number }> | Set<string> | null,
  ): void {
    if (visible === null) {
      this.visibleCameraIdentities = null;
      this.visibleCameraSizes.clear();
    } else if (visible instanceof Map) {
      this.visibleCameraIdentities = new Set(visible.keys());
      this.visibleCameraSizes = new Map(visible);
    } else {
      this.visibleCameraIdentities = new Set(visible);
      this.visibleCameraSizes.clear();
    }
    this.syncCameraSubscriptions();
  }

  getSpeakingIds(): Set<string> {
    return new Set(this.speakingIds);
  }

  onSpeakingChange(listener: (ids: Set<string>) => void): () => void {
    this.speakingListeners.add(listener);
    listener(new Set(this.speakingIds));
    return () => this.speakingListeners.delete(listener);
  }

  private flushSpeakingUpdate(): void {
    this.speakingRafId = null;
    for (const tile of this.state.participants) {
      tile.isSpeaking = this.speakingIds.has(tile.identity);
    }
    const snap = new Set(this.speakingIds);
    for (const fn of this.speakingListeners) {
      fn(snap);
    }
  }

  private scheduleSpeakingEmit(): void {
    if (typeof requestAnimationFrame === "function") {
      if (this.speakingRafId !== null) return;
      this.speakingRafId = requestAnimationFrame(() => this.flushSpeakingUpdate());
      return;
    }
    this.flushSpeakingUpdate();
  }

  private cancelPendingSpeakingEmit(): void {
    if (this.speakingRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.speakingRafId);
    }
    this.speakingRafId = null;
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
        const mst = pub.track?.mediaStreamTrack ?? pub.videoTrack?.mediaStreamTrack ?? null;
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
            if (!isLocal) {
              const shouldSub = this.shouldSubscribeCamera(p.identity);
              setSubIfChanged(pub, shouldSub);
              if (shouldSub) {
                const dims = this.visibleCameraSizes.get(p.identity);
                if (dims && dims.width > 0 && dims.height > 0) {
                  try {
                    pub.setVideoDimensions?.(dims);
                  } catch {
                    // ignore
                  }
                }
              }
            }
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
      if (isLocal) {
        if (!this.state.camEnabled) {
          this.lastLocalVideoTrack = null;
          videoTrack = null;
        } else if (videoTrack && videoTrack.readyState !== "ended") {
          this.lastLocalVideoTrack = videoTrack;
        } else {
          const camSource = this.lk?.Track?.Source?.Camera ?? "camera";
          const camPub = p.getTrackPublication?.(camSource);
          const pubTrack =
            camPub?.track?.mediaStreamTrack ?? camPub?.videoTrack?.mediaStreamTrack ?? null;
          const livePubTrack =
            pubTrack && pubTrack.readyState !== "ended" ? pubTrack : null;
          const liveCachedTrack =
            this.lastLocalVideoTrack && this.lastLocalVideoTrack.readyState !== "ended"
              ? this.lastLocalVideoTrack
              : null;
          videoTrack = livePubTrack ?? liveCachedTrack ?? this.previewVideoTrack ?? null;
          if (livePubTrack) {
            this.lastLocalVideoTrack = livePubTrack;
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
    let effectiveMek: Uint8Array | null | undefined = params.mek;
    const mekCopy = new Uint8Array(32);
    let fallbackHandoffMek: Uint8Array | null = null;
    let localRoom: LiveKitLikeRoom | null = null;
    let localWorker: Worker | null = null;
    let localProxyId: string | null = null;
    let warmMicStream: MediaStream | null = null;
    const inputMode = params.inputMode ?? "voice_activity";

    const stopWarmMicStream = () => {
      if (!warmMicStream) return;
      const stream = warmMicStream;
      warmMicStream = null;
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
    };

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
      stopWarmMicStream();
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

      // Route calls to the native Rust LiveKit + SFrame engine when opted in and ready.
      // Audio-only stays native on all OSes. On Windows/macOS before direct Rust capture,
      // video calls route to WebView2/WKWebView HW H.264 + Simulcast while Linux stays native.
      let nativeStatus: NativeAudioEngineStatusDto | null = null;
      let resolvedPlatform = "";
      if (params.preferNativeAudio) {
        const [st, plat] = await Promise.all([
          this.getCachedNativeAudioStatus(),
          this.getCachedPlatform().catch(() => ""),
        ]);
        nativeStatus = st;
        resolvedPlatform = (plat || "").toLowerCase();
        if (this.connectGen !== myGen) return;
      }
      if (
        selectAudioTransportBackend(
          {
            preferNativeAudio: params.preferNativeAudio,
            hasVideo: Boolean(params.startWithVideo),
            platform: resolvedPlatform,
          },
          nativeStatus,
        ) === "native-audio"
      ) {
        const isWinOrMac = resolvedPlatform === "windows" || resolvedPlatform === "macos";
        const supportsNativeVideo =
          nativeStatus?.video_supported === true &&
          (!isWinOrMac || nativeStatus?.native_screen_capture_supported === true);
        if (!validateSframeMek(effectiveMek)) {
          failClosed(
            "Missing or invalid 32-byte SFrame MEK; refusing unencrypted media connection.",
          );
        }
        const validMek = effectiveMek as Uint8Array;
        let relayServers: Array<{ urls: string[]; username?: string; credential?: string }> | undefined;
        if (params.relayOnly) {
          const turnOnly = filterTurnOnlyIceServers(params.relayIceServers);
          if (turnOnly.length === 0) {
            failClosed(
              "Relayed federated call requires a TURN/TURNS relay server to protect your IP. Refusing direct connection.",
            );
          }
          relayServers = turnOnly.map((entry) => ({
            urls: Array.isArray(entry.urls) ? entry.urls : [entry.urls],
            ...(entry.username ? { username: entry.username } : {}),
            ...(entry.credential ? { credential: entry.credential } : {}),
          }));
        }

        this.activeParams = params;
        this.activeRoomApi = params.roomApi ?? null;
        this.speakingIds.clear();
        this.screenWatchedMap.clear();
        const startMic = params.startMicEnabled ?? inputMode !== "push_to_talk";
        this.preferredOutput = params.preferredDevices?.output || "Default";
        this.preferredVideo = params.preferredDevices?.video || "Default";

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
          camEnabled: false,
          inputMode,
          isFederated: Boolean(params.isFederated),
        };
        this.emit();

        mekCopy.set(validMek);
        const mekB64 = localBytesToBase64(mekCopy);
        const handoffMek = new Uint8Array(mekCopy);
        fallbackHandoffMek = handoffMek;
        mekCopy.fill(0);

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

        let pendingNativeSnapshot: NativeAudioParticipantDto[] | null = null;
        const onEvent = this.createChannelFn<NativeAudioEventDto>();
        const onVideoFrame = supportsNativeVideo
          ? this.createChannelFn<ArrayBuffer | Uint8Array | number[]>()
          : undefined;
        if (onVideoFrame) {
          onVideoFrame.onmessage = (raw) => {
            if (this.connectGen !== myGen || !this.nativeAudioActive) return;
            const decoded = decodeCfvfFrame(raw);
            if (!decoded) return;
            const key = `${decoded.identity}:${decoded.kind}`;
            const set = this.nativeVideoListeners.get(key);
            if (!set || set.size === 0) return;
            for (const fn of set) {
              try {
                fn(decoded);
              } catch {
                // ignore listener error
              }
            }
          };
        }
        onEvent.onmessage = (ev: NativeAudioEventDto) => {
          if (this.connectGen !== myGen) return;
          if (!this.nativeAudioActive) {
            if (ev.type === "participant_snapshot") {
              pendingNativeSnapshot = ev.participants;
            }
            return;
          }
          if (ev.type === "participant_snapshot") {
            this.applyNativeParticipantSnapshot(ev.participants);
            this.emit();
            if (
              !this.nativeVideoSupported &&
              ev.participants.some((p) => !p.is_local && p.has_video) &&
              !this.nativeHandoffInFlight
            ) {
              void this.handoffNativeToJs({ startWithVideo: false });
            }
          } else if (ev.type === "active_speakers") {
            this.speakingIds = new Set(ev.identities);
            this.scheduleSpeakingEmit();
          } else if (ev.type === "mic_state") {
            this.state.micEnabled = ev.enabled;
            const local = this.state.participants.find((p) => p.isLocal);
            if (local) {
              if (ev.speaking) this.speakingIds.add(local.identity);
              else this.speakingIds.delete(local.identity);
            }
            this.scheduleSpeakingEmit();
            this.emit();
          } else if (ev.type === "reconnecting") {
            if (this.state.status !== "reconnecting") {
              this.state.status = "reconnecting";
              this.emit();
            }
          } else if (ev.type === "reconnected") {
            this.state.status = "connected";
            this.state.error = null;
            this.emit();
          } else if (ev.type === "disconnected") {
            void this.handleUnexpectedDisconnect();
          } else if (ev.type === "error") {
            void this.handleUnexpectedDisconnect(ev.message, false);
          }
        };

        const proc = loadAudioProcessingPrefs();
        let res: {
          connected: boolean;
          e2ee_enabled: boolean;
          mic_enabled: boolean;
          local_identity?: string;
          local_name?: string;
          warnings?: string[];
        } | null = null;
        let nativeFallbackToJs = false;
        try {
          if (onVideoFrame) {
            await this.invokeFn("media_native_video_attach_channel", { onVideoFrame });
          }
          res = await this.invokeFn<{
            connected: boolean;
            e2ee_enabled: boolean;
            mic_enabled: boolean;
            local_identity?: string;
            local_name?: string;
            warnings?: string[];
          }>("media_native_audio_connect", {
            params: {
              livekit_url: connectUrl,
              token: params.token,
              mek_b64: mekB64,
              server_url: params.serverUrl,
              start_mic_enabled: startMic,
              ptt_mode: inputMode === "push_to_talk",
              input_device: params.preferredDevices?.input,
              output_device: params.preferredDevices?.output,
              echo_cancellation: proc.echoCancellation,
              noise_suppression: proc.noiseSuppression,
              auto_gain_control: proc.autoGainControl,
              relay_only: Boolean(params.relayOnly),
              relay_ice_servers: relayServers,
              audio_profile: params.audioProfile ?? "voice_standard",
            },
            onEvent,
          });
        } catch (nativeErr) {
          if (this.connectGen !== myGen) {
            await cleanupLocal();
            return;
          }
          const msg = nativeErr instanceof Error ? nativeErr.message : String(nativeErr);
          const isAuthOrNetworkOrSecurityError =
            Boolean(this.state.e2eeBlockedReason) ||
            /timed out|unreachable|invalid livekit|401|403|not allowed|refusing unencrypted|turn\/turns/i.test(
              msg,
            );
          await this.invokeFn("media_native_audio_disconnect").catch(() => {});
          await cleanupLocal();
          if (isAuthOrNetworkOrSecurityError) {
            throw nativeErr;
          }
          // Fall back safely to WebView LiveKit + SFrame on local native runtime/device/IPC errors.
          nativeFallbackToJs = true;
        }

        if (!nativeFallbackToJs) {
          if (this.connectGen !== myGen) {
            await this.invokeFn("media_native_audio_disconnect").catch(() => {});
            await cleanupLocal();
            return;
          }
          if (!res?.connected || !res?.e2ee_enabled) {
            await this.invokeFn("media_native_audio_disconnect").catch(() => {});
            await cleanupLocal();
            return failClosed("Native Rust audio engine refused connection without confirmed SFrame E2EE.");
          }
          const nativeRes = res;
          const initialSnapshot = pendingNativeSnapshot as NativeAudioParticipantDto[] | null;

          this.nativeAudioActive = true;
          this.nativeVideoSupported = supportsNativeVideo;
          this.nativeHandoffParams = { ...params, mek: null };
          this.nativeHandoffMek = handoffMek;
          fallbackHandoffMek = null;
          this.state.status = "connected";
          this.state.e2eeActive = true;
          this.state.e2eeBlockedReason = null;
          this.state.error = null;
          this.state.micEnabled = nativeRes.mic_enabled;
          if (initialSnapshot && initialSnapshot.length > 0) {
            this.applyNativeParticipantSnapshot(initialSnapshot);
          } else if (nativeRes.local_identity) {
            this.applyNativeParticipantSnapshot([
              {
                identity: nativeRes.local_identity,
                name: nativeRes.local_name || nativeRes.local_identity,
                is_local: true,
                muted: !nativeRes.mic_enabled,
                speaking: false,
                has_video: false,
                has_screen_share: false,
              },
            ]);
          }
          this.emit();
          if (params.startWithVideo && this.nativeVideoSupported) {
            try {
              await this.setCamEnabled(true);
            } catch (camErr) {
              this.state.camEnabled = false;
              this.state.error = `Camera unavailable (${camErr instanceof Error ? camErr.message : String(camErr)})`;
              this.emit();
            }
          }
          if (
            !this.nativeVideoSupported &&
            initialSnapshot?.some((p) => !p.is_local && p.has_video) &&
            !this.nativeHandoffInFlight
          ) {
            void this.handoffNativeToJs({ startWithVideo: false });
          }
          return;
        }

        effectiveMek = handoffMek;
      }

      const lk = await this.loadLiveKit();
      if (this.connectGen !== myGen) return;
      this.lk = lk;

      // Fail-closed SFrame E2EE validation before any network connection.
      if (!lk.isE2EESupported()) {
        failClosed(
          "This runtime does not support SFrame E2EE (RTCRtpScriptTransform / Encoded Insertable Streams). Refusing unencrypted media connection.",
        );
      }

      if (!validateSframeMek(effectiveMek)) {
        failClosed(
          "Missing or invalid 32-byte SFrame MEK; refusing unencrypted media connection.",
        );
      }
      const validMek = effectiveMek as Uint8Array;

      const audioProcessing = loadAudioProcessingPrefs();
      let relayRtcConfig: RTCConfiguration | undefined;
      if (params.relayOnly) {
        const turnOnly = filterTurnOnlyIceServers(params.relayIceServers);
        if (turnOnly.length === 0) {
          failClosed(
            "Relayed federated call requires a TURN/TURNS relay server to protect your IP. Refusing direct connection.",
          );
        }
        relayRtcConfig = {
          iceTransportPolicy: "relay",
          iceServers: turnOnly,
        };
      }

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
      const useProxy = shouldUseWssProxy(effectiveCaPem, params.livekitUrl);

      // Run proxy startup, SFrame E2EE worker init, platform probe, and mic mDNS warmup in parallel.
      const [proxySettled, workerSettled, platformSettled, warmMicSettled] = await Promise.allSettled([
        useProxy ? this.proxyOps.startWss(params.livekitUrl, params.serverUrl) : Promise.resolve(null),
        (async () => await this.createWorkerFn())(),
        this.getCachedPlatform(),
        startMic && !params.relayOnly
          ? this.warmMicCaptureFn(audioProcessing).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (proxySettled.status === "fulfilled" && proxySettled.value) {
        localProxyId = proxySettled.value.proxy_id;
        this.proxyId = localProxyId;
        connectUrl = proxySettled.value.local_ws_url;
      }
      if (warmMicSettled.status === "fulfilled" && warmMicSettled.value) {
        warmMicStream = warmMicSettled.value;
      }
      if (workerSettled.status === "fulfilled" && workerSettled.value) {
        localWorker = workerSettled.value;
        this.worker = localWorker;
      }

      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }
      if (proxySettled.status === "rejected") {
        await cleanupLocal();
        throw proxySettled.reason;
      }
      // Fail-closed E2EE worker validation BEFORE connecting to SFU.
      if (workerSettled.status === "rejected") {
        await cleanupLocal();
        const err = workerSettled.reason;
        const detail = err instanceof Error ? err.message : String(err);
        return failClosed(`Failed to start SFrame encryption worker (${detail}). Refusing unencrypted media connection.`);
      }
      const activeWorker = workerSettled.value;
      if (!activeWorker) {
        await cleanupLocal();
        return failClosed("SFrame encryption worker is unavailable in this runtime. Refusing unencrypted media connection.");
      }
      if (typeof activeWorker.addEventListener === "function") {
        activeWorker.addEventListener("error", () => {
          if (this.disconnectPromise || this.connectGen !== myGen || this.worker !== activeWorker) return;
          this.connectGen += 1;
          this.disconnectPromise = this.handleUnexpectedDisconnect(
            "SFrame encryption worker failed to load.",
            true,
          ).finally(() => {
            this.disconnectPromise = null;
          });
        });
      }

      const keyProvider = new lk.ExternalE2EEKeyProvider();
      this.keyProvider = keyProvider;
      try {
        await keyProvider.setKey(mekCopy.buffer);
      } finally {
        mekCopy.fill(0);
        validMek.fill(0);
        if (fallbackHandoffMek) {
          fallbackHandoffMek.fill(0);
          fallbackHandoffMek = null;
        }
      }
      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }

      const platform = (platformSettled.status === "fulfilled" ? platformSettled.value : "linux").toLowerCase();
      this.isLinuxPlatform = platform === "linux";
      // WebKitGTK's GStreamer pipeline logs missing `audiornnoise` when noiseSuppression is enabled.
      const effectiveAudioProcessing: AudioProcessingPrefs = this.isLinuxPlatform
        ? { ...audioProcessing, noiseSuppression: false }
        : audioProcessing;
      const enableModernWebRtc = platform === "windows" || platform === "macos";
      const preferredVideoCodec = selectPreferredVideoCodec(platform);
      this.preferredVideoCodec = preferredVideoCodec;
      const roomOpts: Record<string, unknown> = {
        // Keep adaptiveStream: false everywhere (MediaStage binds srcObject directly,
        // not remoteVideoTrack.attach(), so adaptiveStream disables remote video).
        // Keep singlePeerConnection: false for Tauri CSP / WSS proxy compatibility.
        // Enable dtx, dynacast, and camera simulcast on Windows/macOS while keeping
        // Linux WebKitGTK (GStreamer webrtcbin) on conservative settings.
        adaptiveStream: false,
        dynacast: enableModernWebRtc,
        autoSubscribe: false,
        singlePeerConnection: false,
        publishDefaults: {
          simulcast: enableModernWebRtc,
          backupCodec: false,
          videoCodec: preferredVideoCodec,
          dtx: enableModernWebRtc,
          red: false,
        },
        e2ee: { keyProvider, worker: activeWorker },
        audioCaptureDefaults: {
          echoCancellation: effectiveAudioProcessing.echoCancellation,
          noiseSuppression: effectiveAudioProcessing.noiseSuppression,
          autoGainControl: effectiveAudioProcessing.autoGainControl,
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
          this.applySinkId(this.preferredOutput);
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
          const next = new Set(
            Array.isArray(speakers) ? speakers.map((s) => s.identity).filter(Boolean) : [],
          );
          let changed = next.size !== this.speakingIds.size;
          if (!changed) {
            for (const id of next) {
              if (!this.speakingIds.has(id)) {
                changed = true;
                break;
              }
            }
          }
          if (!changed) return;
          this.speakingIds = next;
          this.scheduleSpeakingEmit();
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
      // LiveKit's CoreRoom.connect emits Disconnected synchronously before rejecting
      // on connection failure; ignore it until connect() succeeds so catch(err)
      // preserves the real error instead of masking it as a dropped session.
      // Also guard Connected / ConnectionStateChanged so initial connect finalizes
      // cleanly after e2eeActive and initial mic/camera setup finish.
      let connectCompleted = false;
      const markReconnected = () => {
        if (this.state.status !== "connected") {
          this.state.status = "connected";
          this.state.error = null;
          this.syncParticipants();
        }
      };
      if (ev.Reconnecting) {
        room.on(ev.Reconnecting, () => {
          if (this.disconnectPromise || this.connectGen !== myGen || this.room !== room) return;
          if (this.state.status !== "reconnecting") {
            this.state.status = "reconnecting";
            this.emit();
          }
        });
      }
      if (ev.Reconnected) {
        room.on(ev.Reconnected, () => {
          if (this.disconnectPromise || this.connectGen !== myGen || this.room !== room) return;
          this.state.status = "connected";
          this.state.error = null;
          this.syncParticipants();
        });
      }
      if (ev.Connected) {
        room.on(ev.Connected, () => {
          if (!connectCompleted || this.disconnectPromise || this.connectGen !== myGen || this.room !== room) return;
          markReconnected();
        });
      }
      if (ev.ConnectionStateChanged) {
        room.on(ev.ConnectionStateChanged, (connState: unknown) => {
          if (!connectCompleted || this.disconnectPromise || this.connectGen !== myGen || this.room !== room) return;
          const normalized = typeof connState === "string" ? connState.toLowerCase() : "";
          if (normalized === "connected") {
            markReconnected();
          } else if (normalized === "reconnecting") {
            if (this.state.status !== "reconnecting") {
              this.state.status = "reconnecting";
              this.emit();
            }
          }
          // Ignore "signalreconnecting" (silent signal-only resume) and "disconnected" (handled by ev.Disconnected).
        });
      }
      room.on(ev.Disconnected, () => {
        if (!connectCompleted || this.disconnectPromise || this.connectGen !== myGen || this.room !== room) return;
        this.connectGen += 1;
        this.disconnectPromise = this.handleUnexpectedDisconnect().finally(() => {
          this.disconnectPromise = null;
        });
      });

      // Enable SFrame E2EE BEFORE connecting so initial transceivers are armed with frame cryptors.
      await room.setE2EEEnabled(true);
      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }

      if (startVideo && !params.relayOnly) {
        // Show local camera preview immediately while LiveKit negotiates WebRTC.
        try {
          const previewConstraint: MediaTrackConstraints | boolean =
            this.preferredVideo && this.preferredVideo !== "Default"
              ? { deviceId: { ideal: this.preferredVideo } }
              : true;
          const previewStream = await this.getUserMediaFn({
            video: previewConstraint,
            audio: false,
          });
          const pTrack = previewStream.getVideoTracks()[0] ?? null;
          if (pTrack) {
            this.stopPreviewVideoTrack();
            this.previewVideoTrack = pTrack;
            this.syncLocalPreviewTile();
            this.emit();
          }
        } catch {
          // ignore preview error; setCameraEnabled will surface camera failure after connect
        }
      }

      const connectOpts: Record<string, unknown> = {
        peerConnectionTimeout: 22_000,
        maxRetries: 2,
        disableIceLite: true,
        ...(relayRtcConfig ? { rtcConfig: relayRtcConfig } : {}),
      };
      try {
        await room.connect(connectUrl, params.token, connectOpts);
      } catch (firstErr) {
        const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        if (
          this.connectGen === myGen &&
          /could not establish pc connection/i.test(firstMsg)
        ) {
          await room.connect(connectUrl, params.token, {
            ...connectOpts,
            peerConnectionTimeout: 15_000,
          });
        } else {
          throw firstErr;
        }
      }
      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }
      connectCompleted = true;
      // Release warmup mic stream before LiveKit acquires the microphone (avoids PipeWire/ALSA busy errors).
      stopWarmMicStream();

      this.preferredOutput = params.preferredDevices?.output || "Default";
      if (params.preferredDevices) {
        const devices = await this.enumerateNavigatorDevicesFn();
        if (this.connectGen !== myGen) {
          await cleanupLocal();
          return;
        }
        const applyMatch = async (kind: MediaDeviceKind, pref?: string) => {
          if (!pref || pref === "Default") return;
          const cachedList =
            kind === "audioinput"
              ? this.lastEnumeratedDevices?.audioInputs
              : kind === "videoinput"
                ? this.lastEnumeratedDevices?.videoInputs
                : undefined;
          const prefLabel = cachedList?.find((d) => d.deviceId === pref)?.label?.trim().toLowerCase();
          const match = devices.find(
            (d) =>
              d.kind === kind &&
              (d.deviceId === pref ||
                d.label === pref ||
                (prefLabel ? d.label.trim().toLowerCase() === prefLabel : false)),
          );
          if (match?.deviceId && (kind === "audioinput" || kind === "videoinput")) {
            await room.switchActiveDevice(kind, match.deviceId).catch(() => {});
          }
        };
        await applyMatch("audioinput", params.preferredDevices.input);
        await applyMatch("videoinput", params.preferredDevices.video);
      }
      if (this.preferredOutput !== "Default") {
        this.applyOutputRouteOnce(this.preferredOutput);
      }

      const captureWarnings: string[] = [];
      if (startMic) {
        try {
          await room.localParticipant.setMicrophoneEnabled(true, effectiveAudioProcessing);
        } catch (micErr) {
          this.state.micEnabled = false;
          captureWarnings.push(
            `Microphone unavailable (${micErr instanceof Error ? micErr.message : String(micErr)})`,
          );
        }
      } else {
        await room.localParticipant.setMicrophoneEnabled(false).catch(() => {});
      }
      if (startVideo) {
        try {
          this.stopPreviewVideoTrack();
          await room.localParticipant.setCameraEnabled(true);
        } catch (camErr) {
          this.state.camEnabled = false;
          captureWarnings.push(
            `Camera unavailable (${camErr instanceof Error ? camErr.message : String(camErr)})`,
          );
        }
      }
      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }

      const roomState = typeof room.state === "string" ? room.state.toLowerCase() : "";
      this.state.status = roomState === "reconnecting" ? "reconnecting" : "connected";
      this.state.e2eeActive = true;
      this.state.error = captureWarnings.length > 0 ? captureWarnings.join(" · ") : null;
      this.syncParticipants();
    } catch (err) {
      if (this.connectGen !== myGen) {
        await cleanupLocal();
        return;
      }
      const msg = this.state.e2eeBlockedReason ?? formatMediaConnectError(err, params);
      await cleanupLocal();
      await this.cleanupResources();
      if (params.mode === "channel" && params.roomApi?.leaveChannel) {
        await params.roomApi.leaveChannel(params.channelId).catch(() => {});
      }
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
      if (err instanceof Error && msg === err.message) {
        throw err;
      }
      throw new Error(msg);
    } finally {
      stopWarmMicStream();
      mekCopy.fill(0);
      if (fallbackHandoffMek) {
        fallbackHandoffMek.fill(0);
        fallbackHandoffMek = null;
      }
      if (params.mek instanceof Uint8Array) {
        params.mek.fill(0);
      }
    }
  }

  private async preparePreConnect(
    params: Pick<
      MediaConnectParams,
      "mode" | "accountKey" | "channelId" | "dmId" | "callId" | "title" | "inputMode"
    >,
  ): Promise<number> {
    const myGen = ++this.connectGen;
    await this.disconnectInternal(true, myGen);
    if (this.connectGen !== myGen) return myGen;
    this.state = {
      ...defaultState(),
      status: "connecting",
      mode: params.mode,
      accountKey: params.accountKey,
      channelId: params.channelId,
      dmId: params.dmId ?? null,
      callId: params.callId ?? null,
      title: params.title,
      inputMode: params.inputMode ?? this.state.inputMode,
    };
    this.emit();
    return myGen;
  }

  private setPreConnectError(
    myGen: number,
    params: Pick<
      MediaConnectParams,
      "mode" | "accountKey" | "channelId" | "dmId" | "callId" | "title" | "inputMode"
    >,
    err: unknown,
  ): void {
    if (this.connectGen !== myGen) return;
    const msg = err instanceof Error ? err.message : String(err);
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
      error: msg,
      inputMode: params.inputMode ?? this.state.inputMode,
    };
    this.emit();
  }

  async joinVideoChannel(
    acc: AccountRuntimeState,
    channelId: string,
    title: string,
    options: {
      startWithVideo?: boolean;
      inputMode?: InputMode;
      preferredDevices?: PreferredMediaDevices;
      preferNativeAudio?: boolean;
      audioProfile?: AudioProfile;
      ensureCek?: () => Promise<unknown>;
    } = {},
  ): Promise<void> {
    const preMeta = {
      mode: "channel" as const,
      accountKey: acc.accountKey,
      channelId,
      title,
      inputMode: options.inputMode ?? "voice_activity",
    };
    const preGen = await this.preparePreConnect(preMeta);
    if (this.connectGen !== preGen) return;
    this.prewarm();
    let joined;
    try {
      if (options.ensureCek) {
        await options.ensureCek();
        if (this.connectGen !== preGen) return;
      }
      joined = await acc.client.joinChannel(channelId);
    } catch (err) {
      this.setPreConnectError(preGen, preMeta, err);
      throw err;
    }
    if (this.connectGen !== preGen) return;
    const relayFields = joined as {
      relay_only?: boolean;
      relay_ice_servers?: Array<{
        urls: string | string[];
        username?: string | null;
        credential?: string | null;
      }>;
    };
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
      preferNativeAudio: options.preferNativeAudio,
      audioProfile: options.audioProfile,
      relayOnly: Boolean(relayFields.relay_only),
      relayIceServers: Array.isArray(relayFields.relay_ice_servers)
        ? relayFields.relay_ice_servers.map((entry) => ({
            urls: entry.urls,
            ...(entry.username ? { username: entry.username } : {}),
            ...(entry.credential ? { credential: entry.credential } : {}),
          }))
        : undefined,
      preferredDevices: options.preferredDevices,
      roomApi: {
        leaveChannel: (cid) => acc.client.leaveChannel(cid),
        startStream: (cid, opts) => acc.client.startStream(cid, opts),
        stopStream: (cid) => acc.client.stopStream(cid),
        refreshJoin: async () => {
          const r = await acc.client.joinChannel(channelId, { deriveMek: false });
          return { livekitUrl: r.livekit_url, token: r.token };
        },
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
      preferNativeAudio?: boolean;
      audioProfile?: AudioProfile;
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
      preferNativeAudio: options.preferNativeAudio,
      audioProfile: options.audioProfile,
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
      preferNativeAudio?: boolean;
      audioProfile?: AudioProfile;
      ensureCek?: () => Promise<unknown>;
    } = {},
  ): Promise<string> {
    const preMeta = {
      mode: "dm_call" as const,
      accountKey: acc.accountKey,
      channelId: dmId,
      dmId,
      title,
      inputMode: options.inputMode ?? "voice_activity",
    };
    const preGen = await this.preparePreConnect(preMeta);
    if (this.connectGen !== preGen) return "";
    this.prewarm();
    let call;
    try {
      if (options.ensureCek) {
        await options.ensureCek();
        if (this.connectGen !== preGen) return "";
      }
      call = await acc.client.ringDmCall(dmId, callType);
    } catch (err) {
      this.setPreConnectError(preGen, preMeta, err);
      throw err;
    }
    if (this.connectGen !== preGen) {
      await acc.client.endDmCall(dmId, call.call_id).catch(() => {});
      return "";
    }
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
      preferNativeAudio?: boolean;
      audioProfile?: AudioProfile;
      ensureCek?: () => Promise<unknown>;
    } = {},
  ): Promise<void> {
    const preMeta = {
      mode: "dm_call" as const,
      accountKey: acc.accountKey,
      channelId: dmId,
      dmId,
      callId,
      title,
      inputMode: options.inputMode ?? "voice_activity",
    };
    const preGen = await this.preparePreConnect(preMeta);
    if (this.connectGen !== preGen) return;
    this.prewarm();
    let accepted;
    try {
      if (options.ensureCek) {
        await options.ensureCek();
        if (this.connectGen !== preGen) return;
      }
      accepted = await acc.client.acceptDmCall(dmId, callId);
    } catch (err) {
      this.setPreConnectError(preGen, preMeta, err);
      throw err;
    }
    if (this.connectGen !== preGen) return;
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

  private async handleUnexpectedDisconnect(
    overrideError?: string,
    isE2eeBlocked = false,
  ): Promise<void> {
    const prevParams = this.activeParams;
    const prevApi = this.activeRoomApi;
    const hadStream = this.screenStreamRegistered;
    const inputMode = this.state.inputMode;

    await this.stopScreenShareInternal(false);
    await this.cleanupResources();

    this.activeParams = null;
    this.activeRoomApi = null;
    this.screenStreamRegistered = false;
    this.cancelPendingSpeakingEmit();
    this.speakingIds.clear();
    this.visibleCameraIdentities = null;
    this.visibleCameraSizes.clear();
    this.lastNativeVisibleCamerasKey = null;
    this.nativeScreenAudioActive = false;
    this.nativeDirectScreenActive = false;
    this.screenWatchedMap.clear();

    if (prevParams?.mode === "channel" || isE2eeBlocked) {
      const msg =
        overrideError ?? "Voice/video connection dropped. Click Reconnect to rejoin.";
      this.state = {
        ...defaultState(),
        status: "error",
        mode: prevParams?.mode ?? this.state.mode,
        accountKey: prevParams?.accountKey ?? this.state.accountKey,
        channelId: prevParams?.channelId ?? this.state.channelId,
        dmId: prevParams?.dmId ?? this.state.dmId,
        callId: prevParams?.callId ?? this.state.callId,
        title: prevParams?.title ?? this.state.title,
        e2eeActive: false,
        e2eeBlockedReason: isE2eeBlocked ? msg : null,
        error: msg,
        inputMode,
      };
      this.emit();
    } else {
      this.state = { ...defaultState(), inputMode };
      this.emit();
    }

    if (prevParams && prevApi) {
      if (hadStream && prevApi.stopStream) {
        await prevApi.stopStream(prevParams.channelId).catch(() => {});
      }
      if (prevParams.mode === "channel" && prevApi.leaveChannel) {
        await prevApi.leaveChannel(prevParams.channelId).catch(() => {});
      } else if (
        prevParams.mode === "dm_call" &&
        prevParams.dmId &&
        prevApi.endDmCall &&
        isE2eeBlocked
      ) {
        await prevApi.endDmCall(prevParams.dmId, prevParams.callId ?? undefined).catch(() => {});
      }
    }
  }

  private async teardownRemoteAndLocal(notifyApi: boolean, emitIdle = true): Promise<void> {
    const params = this.activeParams;
    const api = this.activeRoomApi;
    const hadStream = this.screenStreamRegistered;

    await this.stopScreenShareInternal(false);
    await this.cleanupResources();

    this.activeParams = null;
    this.activeRoomApi = null;
    this.screenStreamRegistered = false;
    this.cancelPendingSpeakingEmit();
    this.speakingIds.clear();
    this.visibleCameraIdentities = null;
    this.visibleCameraSizes.clear();
    this.lastNativeVisibleCamerasKey = null;
    this.nativeScreenAudioActive = false;
    this.nativeDirectScreenActive = false;
    this.screenWatchedMap.clear();
    this.state = { ...defaultState(), inputMode: this.state.inputMode };
    if (emitIdle) {
      this.emit();
    }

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
    const emitIdle = preserveGen === undefined;
    if (preserveGen === undefined) {
      this.connectGen += 1;
    }
    if (this.disconnectPromise) {
      await this.disconnectPromise;
      if (emitIdle && this.state.status !== "idle") {
        this.stopPreviewVideoTrack();
        this.state = { ...defaultState(), inputMode: this.state.inputMode };
        this.emit();
      }
      return;
    }
    this.disconnectPromise = this.teardownRemoteAndLocal(notifyApi, emitIdle).finally(() => {
      this.disconnectPromise = null;
    });
    await this.disconnectPromise;
  }

  async disconnect(): Promise<void> {
    await this.disconnectInternal(true);
  }

  async setMicEnabled(enabled: boolean): Promise<void> {
    this.state.micEnabled = enabled;
    if (this.nativeAudioActive) {
      await this.invokeFn("media_native_audio_set_mic", { enabled });
      this.state.participants = this.state.participants.map((p) =>
        p.isLocal ? { ...p, muted: !enabled } : p,
      );
      this.emit();
      return;
    }
    if (this.room) {
      const prefs = loadAudioProcessingPrefs();
      const effectivePrefs = this.isLinuxPlatform
        ? { ...prefs, noiseSuppression: false }
        : prefs;
      await this.room.localParticipant.setMicrophoneEnabled(
        enabled,
        enabled ? effectivePrefs : undefined,
      );
      this.syncParticipants();
    } else {
      this.emit();
    }
  }

  private stopPreviewVideoTrack(): void {
    const track = this.previewVideoTrack;
    this.previewVideoTrack = null;
    if (track) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
  }

  private syncLocalPreviewTile(): void {
    const withoutPreview = this.state.participants.filter((p) => p.identity !== "local-preview");
    if (this.previewVideoTrack) {
      this.state.participants = [
        {
          identity: "local-preview",
          name: "You (Camera Preview)",
          isLocal: true,
          isSpeaking: false,
          muted: !this.state.micEnabled,
          camEnabled: true,
          screenSharing: false,
          screenWatched: false,
          volume: 1,
          localMuted: false,
          videoTrack: this.previewVideoTrack,
          screenTrack: null,
          audioTrack: null,
          screenAudioTrack: null,
        },
        ...withoutPreview,
      ];
    } else {
      this.state.participants = withoutPreview;
    }
  }

  async setCamEnabled(enabled: boolean): Promise<void> {
    if (this.nativeAudioActive && this.nativeVideoSupported) {
      if (!enabled) {
        this.state.camEnabled = false;
        this.lastLocalVideoTrack = null;
        await this.stopNativeCameraLocal(true);
        this.state.participants = this.state.participants.map((p) =>
          p.isLocal ? { ...p, camEnabled: false, videoTrack: null } : p,
        );
        this.emit();
        return;
      }
      const videoConstraint: MediaTrackConstraints = {
        width: { ideal: 640 },
        height: { ideal: 360 },
        frameRate: { ideal: 24 },
        ...(this.preferredVideo && this.preferredVideo !== "Default"
          ? { deviceId: { ideal: this.preferredVideo } }
          : {}),
      };
      const stream = await this.getUserMediaFn({ video: videoConstraint, audio: false });
      const track = stream.getVideoTracks()[0] ?? null;
      if (!track) {
        stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // ignore
          }
        });
        throw new Error("No camera video track available.");
      }
      await this.stopNativeCameraLocal(false);
      this.nativeCamStream = stream;
      this.nativeCamTrack = track;
      this.state.camEnabled = true;
      this.state.participants = this.state.participants.map((p) =>
        p.isLocal ? { ...p, camEnabled: true, videoTrack: track } : p,
      );
      this.emit();

      const settings = typeof track.getSettings === "function" ? track.getSettings() : {};
      const { width, height } = computeEvenScaledDimensions(
        settings.width ?? 640,
        settings.height ?? 360,
        640,
        360,
      );
      try {
        await this.invokeFn("media_native_video_start", {
          kind: "camera",
          width,
          height,
          maxBitrate: 1_200_000,
          maxFramerate: 24,
        });
        this.nativeCamPump = new NativeVideoFramePump({
          track,
          kind: "camera",
          maxWidth: 640,
          maxHeight: 360,
          targetFps: 24,
          pushFrame: (bytes, w, h) => this.pushRawVideoFrameFn("camera", bytes, w, h),
        });
        this.nativeCamPump.start();
      } catch (err) {
        this.state.camEnabled = false;
        await this.stopNativeCameraLocal(true);
        this.state.participants = this.state.participants.map((p) =>
          p.isLocal ? { ...p, camEnabled: false, videoTrack: null } : p,
        );
        this.emit();
        throw err;
      }
      return;
    }
    if (this.nativeAudioActive && enabled) {
      const handedOff = await this.handoffNativeToJs({ startWithVideo: true });
      if (handedOff) return;
    }
    this.state.camEnabled = enabled;
    if (!enabled) {
      this.lastLocalVideoTrack = null;
    }
    if (this.room) {
      if (enabled) {
        // Release standalone preview track before LiveKit acquires the camera (avoids V4L2 busy errors).
        this.stopPreviewVideoTrack();
      }
      await this.room.localParticipant.setCameraEnabled(enabled);
      this.syncParticipants();
      return;
    }
    if (!enabled) {
      this.stopPreviewVideoTrack();
      this.syncLocalPreviewTile();
      this.emit();
      return;
    }
    try {
      const videoConstraint: MediaTrackConstraints | boolean =
        this.preferredVideo && this.preferredVideo !== "Default"
          ? { deviceId: { ideal: this.preferredVideo } }
          : true;
      const stream = await this.getUserMediaFn({ video: videoConstraint, audio: false });
      const track = stream.getVideoTracks()[0] ?? null;
      this.stopPreviewVideoTrack();
      this.previewVideoTrack = track;
      this.syncLocalPreviewTile();
      this.emit();
    } catch (err) {
      this.state.camEnabled = false;
      this.stopPreviewVideoTrack();
      this.syncLocalPreviewTile();
      this.emit();
      throw err;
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
    if (this.nativeAudioActive && this.nativeVideoSupported) {
      const preset = options.preset ?? "720p30";
      const targetFps = preset === "1080p60" ? 30 : 24;
      const includeAudio = Boolean(options.includeAudio);
      const rawAppTarget =
        options.appAudioTargetId !== undefined
          ? options.appAudioTargetId
          : getPreferredAppAudioTargetId();
      const appAudioTargetId =
        typeof rawAppTarget === "string" && rawAppTarget.trim().length > 0
          ? rawAppTarget.trim()
          : null;

      // Attempt direct Rust DesktopCapturer screen share first (zero WebView hop).
      // Only activate direct mode on an explicit `{ started: true }` response so
      // legacy fallbacks and tests returning `undefined` continue through getDisplayMedia.
      let directResult: { started: boolean; width: number; height: number } | undefined;
      try {
        const res = await this.invokeFn<{ started: boolean; width: number; height: number }>(
          "media_native_screen_capture_start",
          {
            sourceId: options.sourceId ?? null,
            preset,
            contentHint: options.contentHint ?? (preset === "1080p60" ? "motion" : "detail"),
          },
        );
        if (res && typeof res === "object" && res.started === true) {
          directResult = res;
        }
      } catch {
        directResult = undefined;
      }

      if (directResult) {
        let nativeAudioStarted = false;
        if (includeAudio || appAudioTargetId) {
          try {
            const started = await this.invokeFn<boolean>("media_native_screen_audio_start", {
              targetId: appAudioTargetId,
            });
            nativeAudioStarted = started === true;
          } catch {
            nativeAudioStarted = false;
          }
        }
        let registeredNewStream = false;
        if (this.activeParams?.mode === "channel" && this.activeRoomApi?.startStream) {
          try {
            await this.activeRoomApi.startStream(this.activeParams.channelId, {
              streamType: "screen",
              preset,
              hasAudio: nativeAudioStarted,
            });
            registeredNewStream = true;
          } catch (err) {
            if (nativeAudioStarted) {
              await this.invokeFn("media_native_screen_audio_stop").catch(() => {});
            }
            await this.invokeFn("media_native_screen_capture_stop").catch(() => {});
            throw err;
          }
        }
        if (this.state.screenSharing || this.screenVideoTrack) {
          await this.stopScreenShareInternal(false);
        }
        if (registeredNewStream) {
          this.screenStreamRegistered = true;
        }
        this.nativeDirectScreenActive = true;
        this.nativeScreenAudioActive = nativeAudioStarted;
        this.state.screenSharing = true;
        this.state.screenPreset = preset;
        this.activeAppAudioTargetId = nativeAudioStarted
          ? (appAudioTargetId ?? undefined)
          : undefined;
        this.state.participants = this.state.participants.map((p) =>
          p.isLocal ? { ...p, screenSharing: true, screenWatched: true, screenTrack: null } : p,
        );
        this.emit();
        return true;
      }

      const dims = {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: targetFps },
      };
      let stream: MediaStream;
      try {
        stream = await this.getDisplayMediaFn({ video: dims, audio: false });
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        if (name === "NotAllowedError" || name === "AbortError") {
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
      let nativeAudioStarted = false;
      if (includeAudio || appAudioTargetId) {
        try {
          const started = await this.invokeFn<boolean>("media_native_screen_audio_start", {
            targetId: appAudioTargetId,
          });
          nativeAudioStarted = started === true;
        } catch {
          nativeAudioStarted = false;
        }
      }
      let registeredNewStream = false;
      if (this.activeParams?.mode === "channel" && this.activeRoomApi?.startStream) {
        try {
          await this.activeRoomApi.startStream(this.activeParams.channelId, {
            streamType: "screen",
            preset,
            hasAudio: nativeAudioStarted,
          });
          registeredNewStream = true;
        } catch (err) {
          if (nativeAudioStarted) {
            await this.invokeFn("media_native_screen_audio_stop").catch(() => {});
            nativeAudioStarted = false;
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
      if (this.state.screenSharing || this.screenVideoTrack) {
        await this.stopScreenShareInternal(false);
      }
      if (registeredNewStream) {
        this.screenStreamRegistered = true;
      }
      this.screenStream = stream;
      this.screenVideoTrack = videoTrack;
      this.nativeScreenAudioActive = nativeAudioStarted;
      this.state.screenSharing = true;
      this.state.screenPreset = preset;
      this.activeAppAudioTargetId = nativeAudioStarted ? (appAudioTargetId ?? undefined) : undefined;
      const onEnded = () => {
        if (this.screenVideoTrack === videoTrack) {
          void this.stopScreenShare();
        }
      };
      this.screenEndedHandler = onEnded;
      videoTrack.addEventListener("ended", onEnded);
      this.state.participants = this.state.participants.map((p) =>
        p.isLocal ? { ...p, screenSharing: true, screenWatched: true, screenTrack: videoTrack } : p,
      );
      this.emit();

      const settings =
        typeof videoTrack.getSettings === "function" ? videoTrack.getSettings() : {};
      const { width, height } = computeEvenScaledDimensions(
        settings.width ?? 1280,
        settings.height ?? 720,
        1280,
        720,
      );
      try {
        await this.invokeFn("media_native_video_start", {
          kind: "screen",
          width,
          height,
          maxBitrate: preset === "1080p60" ? 3_500_000 : 2_200_000,
          maxFramerate: targetFps,
          contentHint: options.contentHint ?? (preset === "1080p60" ? "motion" : "detail"),
        });
        this.nativeScreenPump = new NativeVideoFramePump({
          track: videoTrack,
          kind: "screen",
          maxWidth: 1280,
          maxHeight: 720,
          targetFps,
          pushFrame: (bytes, w, h) => this.pushRawVideoFrameFn("screen", bytes, w, h),
        });
        this.nativeScreenPump.start();
      } catch (err) {
        await this.stopScreenShareInternal(true);
        throw err;
      }
      return true;
    }
    if (this.nativeAudioActive) {
      await this.handoffNativeToJs({ startWithVideo: this.state.camEnabled });
    }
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
    const wantDisplayAudio = includeAudio && !appAudioTargetId;
    let stream: MediaStream;
    try {
      stream = await this.getDisplayMediaFn({
        video: dims,
        audio: wantDisplayAudio,
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "AbortError") {
        // User canceled picker cleanly.
        return false;
      }
      if (wantDisplayAudio) {
        // Some Wayland/WebKitGTK environments reject display audio capture; retry video-only.
        try {
          stream = await this.getDisplayMediaFn({
            video: dims,
            audio: false,
          });
        } catch (retryErr) {
          const retryName = retryErr instanceof Error ? retryErr.name : "";
          if (retryName === "NotAllowedError" || retryName === "AbortError") {
            return false;
          }
          throw retryErr;
        }
      } else {
        throw err;
      }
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

    const contentHint = options.contentHint ?? (preset === "1080p60" ? "motion" : "detail");
    try {
      (videoTrack as MediaStreamTrack & { contentHint?: string }).contentHint = contentHint;
    } catch {
      // contentHint may be read-only in some WebViews
    }
    const screenSource = this.lk?.Track?.Source?.ScreenShare ?? "screen_share";
    const screenAudioSource = this.lk?.Track?.Source?.ScreenShareAudio ?? "screen_share_audio";
    try {
      await this.room.localParticipant.publishTrack(videoTrack, {
        source: screenSource,
        simulcast: false,
        videoCodec: this.preferredVideoCodec,
        degradationPreference: "maintain-resolution",
        screenShareEncoding: {
          maxBitrate: preset === "1080p60" ? 4_500_000 : 2_500_000,
          maxFramerate: preset === "1080p60" ? 60 : 30,
        },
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
    const sPump = this.nativeScreenPump;
    this.nativeScreenPump = null;
    if (sPump) {
      sPump.stop();
    }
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

    if (this.nativeAudioActive && this.nativeVideoSupported) {
      if (this.nativeDirectScreenActive) {
        this.nativeDirectScreenActive = false;
        await this.invokeFn("media_native_screen_capture_stop").catch(() => {});
      } else {
        await this.invokeFn("media_native_video_stop", { kind: "screen" }).catch(() => {});
      }
      if (this.nativeScreenAudioActive) {
        this.nativeScreenAudioActive = false;
        await this.invokeFn("media_native_screen_audio_stop").catch(() => {});
      }
      this.state.participants = this.state.participants.map((p) =>
        p.isLocal ? { ...p, screenSharing: false, screenWatched: false, screenTrack: null } : p,
      );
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
    if (this.nativeAudioActive) {
      const muted = this.participantLocalMuted.get(identity) ?? false;
      void this.invokeFn("media_native_audio_set_participant_gain", {
        participantId: identity,
        gain: clamped,
        muted,
      }).catch(() => {});
      this.state.participants = this.state.participants.map((p) =>
        p.identity === identity ? { ...p, volume: clamped } : p,
      );
      this.emit();
      return;
    }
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
    const isMuted = Boolean(muted);
    this.participantLocalMuted.set(identity, isMuted);
    if (this.nativeAudioActive) {
      const gain = clampVolume(this.participantVolumes.get(identity) ?? 1);
      void this.invokeFn("media_native_audio_set_participant_gain", {
        participantId: identity,
        gain,
        muted: isMuted,
      }).catch(() => {});
      this.state.participants = this.state.participants.map((p) =>
        p.identity === identity ? { ...p, localMuted: isMuted } : p,
      );
      this.emit();
      return;
    }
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
    const isWatched = Boolean(watched);
    this.screenWatchedMap.set(identity, isWatched);
    if (this.nativeAudioActive && this.nativeVideoSupported) {
      void this.invokeFn("media_native_video_set_subscription", {
        participantId: identity,
        kind: "screen",
        subscribed: isWatched,
      }).catch(() => {});
      if (!isWatched && this.state.spotlightIdentity === identity) {
        this.state.spotlightIdentity = null;
      }
      this.state.participants = this.state.participants.map((p) =>
        p.identity === identity ? { ...p, screenWatched: isWatched } : p,
      );
      this.emit();
      return;
    }
    if (this.nativeAudioActive && isWatched) {
      void this.handoffNativeToJs({ startWithVideo: false, preserveScreenWatched: true });
      return;
    }
    if (!isWatched && this.state.spotlightIdentity === identity) {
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
    if (this.nativeAudioActive) {
      void this.invokeFn("media_native_audio_set_deafened", {
        deafened: this.state.deafened,
      }).catch(() => {});
    }
    this.syncRemoteAudioPipelines();
    this.emit();
  }

  setSpotlight(identity: string | null): void {
    this.state.spotlightIdentity = identity;
    this.syncCameraSubscriptions();
    this.emit();
  }

  isNativeAudioActive(): boolean {
    return this.nativeAudioActive;
  }

  syncNativePttPressed(pressed: boolean): void {
    this.state.pttPressed = Boolean(pressed);
    if (this.nativeAudioActive) {
      this.state.micEnabled = Boolean(pressed);
      this.state.participants = this.state.participants.map((p) =>
        p.isLocal ? { ...p, muted: !pressed } : p,
      );
    }
    this.emit();
  }

  setInputMode(mode: InputMode): void {
    this.state.inputMode = mode;
    if (this.nativeAudioActive) {
      const pttMode = mode === "push_to_talk";
      void this.invokeFn("media_native_audio_configure_ptt", {
        pttMode,
        releaseDelayMs: 0,
      }).catch(() => {});
      if (pttMode) {
        // Keep the native track unmuted so lock-free PTT gating works with zero WebView hop.
        void this.invokeFn("media_native_audio_set_mic", { enabled: true }).catch(() => {});
      }
    }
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
      if (this.nativeAudioActive) {
        const mekB64 = localBytesToBase64(copy);
        if (this.nativeHandoffMek) {
          this.nativeHandoffMek.set(copy);
        } else {
          this.nativeHandoffMek = new Uint8Array(copy);
        }
        await this.invokeFn("media_native_audio_update_sframe_key", { mekB64 });
        return;
      }
      const kp = this.keyProvider;
      if (!kp) return;
      await kp.setKey(copy.buffer);
    } finally {
      copy.fill(0);
      newMek.fill(0);
    }
  }

  async switchInputDevice(deviceId: string, label?: string): Promise<void> {
    if (!deviceId) return;
    const cachedLabel =
      label || this.lastEnumeratedDevices?.audioInputs.find((d) => d.deviceId === deviceId)?.label;
    if (this.nativeAudioActive) {
      const dev = cachedLabel || deviceId;
      await this.invokeFn("media_native_audio_set_input_device", {
        device: dev === "Default" ? null : dev,
      });
      return;
    }
    if (!this.room) return;
    const target = deviceId === "Default" ? "default" : deviceId;
    await this.room.switchActiveDevice("audioinput", target);
  }

  async switchOutputDevice(deviceId: string, label?: string): Promise<void> {
    const target = deviceId || "Default";
    this.preferredOutput = target;
    if (this.nativeAudioActive) {
      const dev = label || target;
      await this.invokeFn("media_native_audio_set_output_device", {
        device: dev === "Default" ? null : dev,
      }).catch(() => {});
      if (dev !== "Default") {
        await this.audioOutputOps.applyOutput(dev);
      }
      return;
    }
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
    if (!deviceId) return;
    this.preferredVideo = deviceId;
    if (!this.room) {
      if (this.state.camEnabled) {
        await this.setCamEnabled(true);
      }
      return;
    }
    const target = deviceId === "Default" ? "default" : deviceId;
    await this.room.switchActiveDevice("videoinput", target);
  }

  async enumerateDevices(): Promise<MediaDeviceListDto> {
    const [navDevices, nativeOutputs, nativeAudioDevices] = await Promise.all([
      this.enumerateNavigatorDevicesFn(),
      this.audioOutputOps.listOutputs().catch(() => [] as OutputDeviceDto[]),
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
        ? this.invokeFn<NativeAudioDeviceListDto>("media_native_audio_list_devices").catch(
            () => null,
          )
        : Promise.resolve(null),
    ]);
    const result = buildEnumeratedMediaDevices({
      navDevices,
      nativeOutputs,
      nativeAudioDevices,
    });
    this.lastEnumeratedDevices = result;
    return result;
  }

  private async cleanupResources(): Promise<void> {
    this.stopPreviewVideoTrack();
    await this.stopNativeCameraLocal(false);
    if (this.nativeScreenPump) {
      this.nativeScreenPump.stop();
      this.nativeScreenPump = null;
    }
    this.lastLocalVideoTrack = null;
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
    if (this.nativeAudioActive) {
      this.nativeAudioActive = false;
      this.nativeVideoSupported = false;
      this.clearNativeHandoff();
      await this.invokeFn("media_native_audio_disconnect").catch(() => {});
    } else {
      this.nativeVideoSupported = false;
      this.clearNativeHandoff();
    }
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
