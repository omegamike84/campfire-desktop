import { useEffect, useRef, useState } from "preact/hooks";
import type { MediaDeviceListDto } from "../services/mediaTransport";
import {
  getNativeMediaCapabilities,
  getPreferredAppAudioTargetId,
  listAudioApps,
  setPreferredAppAudioTargetId,
  type AudioAppDto,
  type NativeMediaCapabilitiesDto,
} from "../services/nativeMediaBridge";
import { userInitials } from "../services/avatarCache";
import { i420ToRgba, type DecodedCfvfFrame, type NativeVideoKind } from "../utils/nativeVideoFrame";
import { WebGlYuvRenderer } from "../utils/webglYuvRenderer";
import type { MediaState, ParticipantTile } from "../types";
import {
  IconClose,
  IconHeadphonesOff,
  IconLock,
  IconMaximize,
  IconMic,
  IconMicOff,
  IconPanel,
  IconPhoneOff,
  IconPopout,
  IconScreenShare,
  IconSliders,
  IconVideo,
  IconVideoOff,
  IconVolume,
  IconVolumeOff,
} from "./Icons";

interface MediaStageProps {
  state: MediaState;
  devices: MediaDeviceListDto;
  selectedInput: string;
  selectedOutput: string;
  selectedVideo: string;
  hotkeyActiveLabel?: string | null;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  streamPopoutIdentities?: string[];
  onPopoutFrame?: (identity: string, name: string, frameDataUrl: string) => void;
  onToggleMic: () => void;
  onToggleDeafen: () => void;
  onToggleCam: () => void;
  onToggleScreenShare: (appAudioTargetId?: string) => void;
  onChangeScreenPreset?: (preset: "720p30" | "1080p60") => void;
  onDisconnect: () => void;
  onSetVolume: (identity: string, volume: number) => void;
  onSetLocalMute: (identity: string, muted: boolean) => void;
  onSetScreenWatched: (identity: string, watched: boolean) => void;
  onSetSpotlight: (identity: string | null) => void;
  onPopoutStream: (tile: ParticipantTile) => void;
  onVisibleCameraTilesChange?: (
    visible: Map<string, { width: number; height: number }> | null,
  ) => void;
  subscribeSpeaking?: (listener: (ids: Set<string>) => void) => () => void;
  subscribeNativeVideoFrame?: (
    identity: string,
    kind: NativeVideoKind,
    listener: (frame: DecodedCfvfFrame) => void,
  ) => () => void;
  onRefreshDevices: () => void;
  onSelectInputDevice: (deviceId: string, label: string) => void;
  onSelectOutputDevice: (deviceId: string, label: string) => void;
  onSelectVideoDevice: (deviceId: string, label: string) => void;
  onReconnect?: () => void;
  onCloseStage?: () => void;
}

import { getMediaHeaderStatus } from "../utils/mediaStatus";
import {
  STREAM_POPOUT_CHANNEL,
  STREAM_POPOUT_FOCUSED_INTERVAL_MS,
  STREAM_POPOUT_MAX_BYTES,
  STREAM_POPOUT_MAX_WIDTH,
  STREAM_POPOUT_UNFOCUSED_INTERVAL_MS,
  computeStreamPopoutIntervalMs,
} from "../utils/streamPopout";

export {
  STREAM_POPOUT_FOCUSED_INTERVAL_MS,
  STREAM_POPOUT_UNFOCUSED_INTERVAL_MS,
  computeStreamPopoutIntervalMs,
};

function VideoTrackSurface({
  track,
  muted = false,
  mirror = false,
  className,
  onVideoRef,
}: {
  track: MediaStreamTrack;
  muted?: boolean;
  mirror?: boolean;
  className?: string;
  onVideoRef?: (el: HTMLVideoElement | null) => void;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const onVideoRefLatest = useRef(onVideoRef);
  onVideoRefLatest.current = onVideoRef;

  useEffect(() => {
    const el = ref.current;
    onVideoRefLatest.current?.(el);
    if (!el) return;
    const stream = new MediaStream([track]);
    el.srcObject = stream;
    void el.play().catch(() => {});
    return () => {
      el.srcObject = null;
      onVideoRefLatest.current?.(null);
    };
  }, [track]);

  return (
    <video
      ref={ref}
      className={className}
      autoPlay
      playsInline
      muted={muted}
      style={mirror ? { transform: "scaleX(-1)" } : undefined}
    />
  );
}

function NativeVideoCanvasSurface({
  identity,
  kind,
  className,
  subscribe,
  onCanvasRef,
}: {
  identity: string;
  kind: NativeVideoKind;
  className?: string;
  subscribe: NonNullable<MediaStageProps["subscribeNativeVideoFrame"]>;
  onCanvasRef?: (el: HTMLCanvasElement | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onCanvasRefLatest = useRef(onCanvasRef);
  onCanvasRefLatest.current = onCanvasRef;

  useEffect(() => {
    const canvas = canvasRef.current;
    onCanvasRefLatest.current?.(canvas);
    if (!canvas) return;
    let glRenderer: WebGlYuvRenderer | null = null;
    let glTried = false;
    let ctx2d: CanvasRenderingContext2D | null = null;

    const unsub = subscribe(identity, kind, (frame) => {
      if (canvas.width !== frame.width || canvas.height !== frame.height) {
        canvas.width = frame.width;
        canvas.height = frame.height;
      }
      if (frame.format === "i420" && frame.yuv) {
        if (!glTried) {
          glTried = true;
          glRenderer = WebGlYuvRenderer.create(canvas);
        }
        if (glRenderer && glRenderer.renderI420(frame.yuv, frame.width, frame.height)) {
          return;
        }
        if (!ctx2d) {
          ctx2d = canvas.getContext("2d");
        }
        if (!ctx2d) return;
        try {
          const rgba = i420ToRgba(frame.yuv, frame.width, frame.height);
          ctx2d.putImageData(new ImageData(rgba, frame.width, frame.height), 0, 0);
        } catch {
          // ignore transient frame size mismatch
        }
        return;
      }
      if (!frame.rgba) return;
      if (!ctx2d) {
        ctx2d = canvas.getContext("2d");
      }
      if (!ctx2d) return;
      try {
        ctx2d.putImageData(new ImageData(frame.rgba, frame.width, frame.height), 0, 0);
      } catch {
        // ignore transient frame size mismatch
      }
    });
    return () => {
      unsub();
      glRenderer?.dispose();
      glRenderer = null;
      onCanvasRefLatest.current?.(null);
    };
  }, [identity, kind, subscribe]);

  return <canvas ref={canvasRef} className={className} />;
}

export function MediaStage({
  state,
  devices,
  selectedInput,
  selectedOutput,
  selectedVideo,
  hotkeyActiveLabel,
  sidebarOpen = false,
  onToggleSidebar,
  streamPopoutIdentities = [],
  onPopoutFrame,
  onToggleMic,
  onToggleDeafen,
  onToggleCam,
  onToggleScreenShare,
  onChangeScreenPreset,
  onDisconnect,
  onSetVolume,
  onSetLocalMute,
  onSetScreenWatched,
  onSetSpotlight,
  onPopoutStream,
  onVisibleCameraTilesChange,
  subscribeSpeaking,
  subscribeNativeVideoFrame,
  onRefreshDevices,
  onSelectInputDevice,
  onSelectOutputDevice,
  onSelectVideoDevice,
  onReconnect,
  onCloseStage,
}: MediaStageProps) {
  const [volumePopover, setVolumePopover] = useState<{
    identity: string;
    top: number;
    left: number;
  } | null>(null);
  const [showDevices, setShowDevices] = useState(false);
  const [nativeCaps, setNativeCaps] = useState<NativeMediaCapabilitiesDto | null>(null);
  const [audioApps, setAudioApps] = useState<AudioAppDto[]>([]);
  const [audioAppsLoading, setAudioAppsLoading] = useState(false);
  const [selectedAppAudio, setSelectedAppAudio] = useState<string>(
    () => getPreferredAppAudioTargetId() ?? "",
  );
  const screenVideosRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const screenCanvasesRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const pipProxyVideosRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const tileElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const visibleTilesRef = useRef<Map<string, { width: number; height: number }>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<OffscreenCanvas | null>(null);
  const onVisibleTilesLatest = useRef(onVisibleCameraTilesChange);
  onVisibleTilesLatest.current = onVisibleCameraTilesChange;

  useEffect(() => {
    if (!subscribeSpeaking) return;
    return subscribeSpeaking((ids) => {
      for (const [identity, el] of tileElementsRef.current.entries()) {
        el.classList.toggle("speaking", ids.has(identity));
      }
    });
  }, [subscribeSpeaking]);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || !onVisibleTilesLatest.current) {
      return;
    }
    const visibleMap = visibleTilesRef.current;
    const obs = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const identity = el.dataset.participantIdentity;
          if (!identity) continue;
          if (entry.isIntersecting) {
            const w = Math.round(entry.boundingClientRect.width || el.clientWidth || 0);
            const h = Math.round(entry.boundingClientRect.height || el.clientHeight || 0);
            const prev = visibleMap.get(identity);
            if (!prev || prev.width !== w || prev.height !== h) {
              visibleMap.set(identity, { width: w, height: h });
              changed = true;
            }
          } else if (visibleMap.delete(identity)) {
            changed = true;
          }
        }
        if (changed) {
          onVisibleTilesLatest.current?.(new Map(visibleMap));
        }
      },
      { threshold: 0.05 },
    );
    observerRef.current = obs;
    for (const el of tileElementsRef.current.values()) {
      obs.observe(el);
    }
    return () => {
      obs.disconnect();
      observerRef.current = null;
      visibleMap.clear();
      onVisibleTilesLatest.current?.(new Map());
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getNativeMediaCapabilities()
      .then((caps) => {
        if (!cancelled) setNativeCaps(caps);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshAudioApps = () => {
    if (!nativeCaps?.app_audio_loopback_supported || audioAppsLoading) return;
    setAudioAppsLoading(true);
    void listAudioApps()
      .then((apps) => {
        setAudioApps(Array.isArray(apps) ? apps : []);
      })
      .catch(() => {
        setAudioApps([]);
      })
      .finally(() => {
        setAudioAppsLoading(false);
      });
  };

  useEffect(() => {
    if (!volumePopover && !showDevices) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setVolumePopover(null);
        setShowDevices(false);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (volumePopover && !target?.closest(".media-popover.fixed-volume") && !target?.closest(".media-volume-trigger")) {
        setVolumePopover(null);
      }
      if (showDevices && !target?.closest(".media-devices-wrap")) {
        setShowDevices(false);
      }
    };
    const onViewportChange = () => setVolumePopover(null);
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("resize", onViewportChange);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [volumePopover, showDevices]);

  const popoutStateRef = useRef(state);
  popoutStateRef.current = state;

  // Capture frames via requestVideoFrameCallback (fallback rAF) and encode JPEG Blobs in a
  // dedicated OffscreenCanvas worker (with adaptive 50ms focused / 165ms unfocused throttling).
  useEffect(() => {
    if (streamPopoutIdentities.length === 0) return;
    const bc =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel(STREAM_POPOUT_CHANNEL)
        : null;
    if (!bc && !onPopoutFrame) return;

    let cancelled = false;
    const focusMap = new Map<string, boolean>();
    const inFlight = new Map<string, boolean>();
    const lastCaptureMs = new Map<string, number>();
    const videoCallbacks = new Map<string, { video: HTMLVideoElement; id: number; kind: "rvfc" | "raf" }>();
    let seqCounter = 0;

    const isAnyPopoutFocused = (): boolean => {
      if (focusMap.size === 0) return true;
      for (const focused of focusMap.values()) {
        if (focused) return true;
      }
      return false;
    };

    const deliverBlob = async (id: string, blob: Blob) => {
      if (!blob || cancelled || blob.size > STREAM_POPOUT_MAX_BYTES) return;
      const curState = popoutStateRef.current;
      const tile = curState.participants.find((p) => p.identity === id && p.screenSharing);
      if (!tile) return;
      if (bc && curState.accountKey && curState.channelId) {
        bc.postMessage({
          type: "frame",
          accountKey: curState.accountKey,
          channelId: curState.channelId,
          streamerIdentity: id,
          streamerName: tile.name,
          e2eeActive: curState.e2eeActive,
          active: true,
          blob,
        });
      } else if (onPopoutFrame) {
        const reader = new FileReader();
        const dataUrl = await new Promise<string | null>((resolve) => {
          reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
        if (dataUrl && !cancelled && dataUrl.length <= STREAM_POPOUT_MAX_BYTES) {
          onPopoutFrame(id, tile.name, dataUrl);
        }
      }
    };

    if (bc) {
      bc.onmessage = (ev: MessageEvent<{ type?: string; streamerIdentity?: string; focused?: boolean }>) => {
        const msg = ev.data;
        if (!msg || typeof msg.type !== "string") return;
        const key = msg.streamerIdentity || "__default__";
        if (msg.type === "popout-visibility") {
          focusMap.set(key, Boolean(msg.focused));
        } else if (msg.type === "stream_popout_closed") {
          focusMap.delete(key);
        }
      };
    }

    let encoderWorker: Worker | null = null;
    if (
      typeof Worker !== "undefined" &&
      typeof createImageBitmap === "function" &&
      typeof OffscreenCanvas !== "undefined"
    ) {
      try {
        encoderWorker = new Worker(
          new URL("../workers/streamPopoutEncoder.worker.ts", import.meta.url),
          { type: "module" },
        );
        encoderWorker.onmessage = (ev: MessageEvent<{ seq: number; identity: string; blob: Blob | null }>) => {
          const { identity, blob } = ev.data ?? {};
          if (identity) inFlight.set(identity, false);
          if (!blob || !identity || cancelled) return;
          void deliverBlob(identity, blob);
        };
        encoderWorker.onerror = () => {
          inFlight.clear();
          try {
            encoderWorker?.terminate();
          } catch {
            // ignore
          }
          encoderWorker = null;
        };
      } catch {
        encoderWorker = null;
      }
    }

    const encodeBlobFallbackAsync = async (video: HTMLVideoElement, w: number, h: number): Promise<Blob | null> => {
      if (typeof OffscreenCanvas !== "undefined") {
        let off = offscreenRef.current;
        if (!off || off.width !== w || off.height !== h) {
          off = new OffscreenCanvas(w, h);
          offscreenRef.current = off;
        }
        const ctx = off.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(video, 0, 0, w, h);
        return off.convertToBlob({ type: "image/jpeg", quality: 0.72 });
      }
      let canvas = captureCanvasRef.current;
      if (!canvas) {
        canvas = document.createElement("canvas");
        captureCanvasRef.current = canvas;
      }
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, w, h);
      return new Promise<Blob | null>((resolve) =>
        canvas!.toBlob(resolve, "image/jpeg", 0.72),
      );
    };

    const captureIdentityFrame = (id: string) => {
      if (cancelled || inFlight.get(id)) return;
      const now = performance.now();
      const intervalMs = computeStreamPopoutIntervalMs(isAnyPopoutFocused());
      const prev = lastCaptureMs.get(id) ?? 0;
      if (now - prev < intervalMs) return;

      const curState = popoutStateRef.current;
      const video = screenVideosRef.current.get(id);
      const tile = curState.participants.find((p) => p.identity === id && p.screenSharing);
      if (!video || !tile || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
        return;
      }
      const scale = Math.min(1, STREAM_POPOUT_MAX_WIDTH / video.videoWidth);
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      lastCaptureMs.set(id, now);
      inFlight.set(id, true);

      if (encoderWorker && typeof createImageBitmap === "function") {
        void createImageBitmap(video)
          .then((bitmap) => {
            if (cancelled || !encoderWorker) {
              bitmap.close();
              inFlight.set(id, false);
              return;
            }
            const seq = ++seqCounter;
            encoderWorker.postMessage({ seq, identity: id, bitmap, width: w, height: h, quality: 0.72 }, [bitmap]);
          })
          .catch(() => {
            inFlight.set(id, false);
          });
      } else {
        void encodeBlobFallbackAsync(video, w, h)
          .then(async (blob) => {
            if (blob) await deliverBlob(id, blob);
          })
          .catch(() => {})
          .finally(() => {
            inFlight.set(id, false);
          });
      }
    };

    const scheduleForIdentity = (id: string) => {
      if (cancelled) return;
      const video = screenVideosRef.current.get(id) as
        | (HTMLVideoElement & {
            requestVideoFrameCallback?: (cb: () => void) => number;
            cancelVideoFrameCallback?: (handle: number) => void;
          })
        | undefined;
      const existing = videoCallbacks.get(id);
      if (existing) {
        if (existing.kind === "rvfc") {
          (existing.video as HTMLVideoElement & { cancelVideoFrameCallback?: (h: number) => void })
            .cancelVideoFrameCallback?.(existing.id);
        } else {
          window.cancelAnimationFrame(existing.id);
        }
        videoCallbacks.delete(id);
      }
      if (video && typeof video.requestVideoFrameCallback === "function") {
        const handle = video.requestVideoFrameCallback(() => {
          captureIdentityFrame(id);
          scheduleForIdentity(id);
        });
        videoCallbacks.set(id, { video, id: handle, kind: "rvfc" });
      } else {
        const handle = window.requestAnimationFrame(() => {
          captureIdentityFrame(id);
          scheduleForIdentity(id);
        });
        videoCallbacks.set(id, {
          video: video ?? ({} as HTMLVideoElement),
          id: handle,
          kind: "raf",
        });
      }
    };

    for (const id of streamPopoutIdentities) {
      scheduleForIdentity(id);
    }

    return () => {
      cancelled = true;
      for (const entry of videoCallbacks.values()) {
        if (entry.kind === "rvfc") {
          (entry.video as HTMLVideoElement & { cancelVideoFrameCallback?: (h: number) => void })
            .cancelVideoFrameCallback?.(entry.id);
        } else {
          window.cancelAnimationFrame(entry.id);
        }
      }
      videoCallbacks.clear();
      try {
        encoderWorker?.terminate();
      } catch {
        // ignore
      }
      encoderWorker = null;
      bc?.close();
    };
  }, [onPopoutFrame, streamPopoutIdentities]);

  const participants = state.participants.slice(0, 16);
  const activeScreenTiles = participants.filter(
    (p) =>
      p.screenSharing &&
      (p.isLocal
        ? Boolean(p.screenTrack) || Boolean(subscribeNativeVideoFrame)
        : p.screenWatched && (Boolean(p.screenTrack) || Boolean(subscribeNativeVideoFrame))),
  );
  const [dismissedAutoSpotlightId, setDismissedAutoSpotlightId] = useState<string | null>(null);
  const localScreenTile = activeScreenTiles.find((p) => p.isLocal) ?? null;

  useEffect(() => {
    if (!localScreenTile && dismissedAutoSpotlightId !== null) {
      setDismissedAutoSpotlightId(null);
    }
  }, [localScreenTile, dismissedAutoSpotlightId]);

  const explicitSpotlight = state.spotlightIdentity
    ? participants.find((p) => p.identity === state.spotlightIdentity) ?? null
    : null;
  const spotlightScreenTile =
    (explicitSpotlight && activeScreenTiles.find((p) => p.identity === explicitSpotlight.identity)) ??
    (localScreenTile && dismissedAutoSpotlightId !== localScreenTile.identity
      ? localScreenTile
      : null);
  const spotlightParticipantTile =
    explicitSpotlight && !spotlightScreenTile ? explicitSpotlight : null;
  const hasSpotlight = Boolean(spotlightScreenTile || spotlightParticipantTile);

  const gridScreenTiles = activeScreenTiles.filter(
    (p) => !spotlightScreenTile || p.identity !== spotlightScreenTile.identity,
  );
  const gridParticipants = participants.filter(
    (p) => !spotlightParticipantTile || p.identity !== spotlightParticipantTile.identity,
  );
  const totalGridItems = gridScreenTiles.length + gridParticipants.length;
  const gridCols =
    totalGridItems <= 1
      ? 1
      : totalGridItems <= 4
        ? 2
        : totalGridItems <= 9
          ? 3
          : 4;

  const renderScreenPreviewTile = (tile: ParticipantTile, isSpotlight = false) => {
    const canRenderNativeLocalScreen =
      tile.isLocal && tile.screenSharing && !tile.screenTrack && Boolean(subscribeNativeVideoFrame);
    const canRenderNativeRemoteScreen =
      !tile.isLocal && tile.screenWatched && Boolean(subscribeNativeVideoFrame);
    if (!tile.screenTrack && !canRenderNativeLocalScreen && !canRenderNativeRemoteScreen) {
      return null;
    }
    const isAutoSpotlight = isSpotlight && !explicitSpotlight && tile.isLocal;
    return (
      <div
        key={`${isSpotlight ? "spot-" : ""}screen-${tile.identity}`}
        className={`media-tile screen-preview-tile${isSpotlight ? " spotlight" : ""}`}
      >
        {tile.screenTrack ? (
          <VideoTrackSurface
            track={tile.screenTrack}
            muted
            className="media-video screen"
            onVideoRef={(el) => {
              if (el) screenVideosRef.current.set(tile.identity, el);
              else screenVideosRef.current.delete(tile.identity);
            }}
          />
        ) : (
          <NativeVideoCanvasSurface
            identity={tile.identity}
            kind="screen"
            className="media-video screen"
            subscribe={subscribeNativeVideoFrame!}
            onCanvasRef={(el) => {
              if (el) screenCanvasesRef.current.set(tile.identity, el);
              else screenCanvasesRef.current.delete(tile.identity);
            }}
          />
        )}
        <div className="media-tile-overlay-top">
          <div className="row-start" style={{ gap: "6px" }}>
            <span className="media-pill live">
              <IconScreenShare size={12} /> {tile.isLocal ? "Sharing Screen (Preview)" : "Live Stream"}
            </span>
            {tile.isLocal && (
              <span className="media-pill">{state.screenPreset ?? "720p30"}</span>
            )}
          </div>
          <div className="row-start" style={{ gap: "4px" }}>
            <button
              type="button"
              className="media-tile-btn"
              aria-label={isSpotlight ? "Exit spotlight" : `Spotlight ${tile.name}'s screen`}
              title={isSpotlight ? "Show side-by-side" : "Spotlight screen"}
              onClick={() => {
                if (isSpotlight) {
                  if (isAutoSpotlight) setDismissedAutoSpotlightId(tile.identity);
                  onSetSpotlight(null);
                } else {
                  setDismissedAutoSpotlightId(null);
                  onSetSpotlight(tile.identity);
                }
              }}
            >
              <IconMaximize size={13} />
            </button>
            <button
              type="button"
              className="media-tile-btn"
              aria-label={`Pop out ${tile.name}'s stream`}
              title="Pop out stream window"
              onClick={() => onPopoutStream(tile)}
            >
              <IconPopout size={13} />
            </button>
            {typeof document !== "undefined" &&
              Boolean((document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled) &&
              (Boolean(tile.screenTrack) ||
                (typeof HTMLCanvasElement !== "undefined" &&
                  typeof (HTMLCanvasElement.prototype as HTMLCanvasElement & { captureStream?: () => MediaStream }).captureStream === "function")) && (
                <button
                  type="button"
                  className="media-tile-btn"
                  aria-label={`Picture-in-Picture ${tile.name}'s stream`}
                  title="Toggle native Picture-in-Picture"
                  onClick={() => {
                    const docPip = document as Document & {
                      pictureInPictureElement?: Element | null;
                      exitPictureInPicture?: () => Promise<void>;
                    };
                    let videoEl = screenVideosRef.current.get(tile.identity) as
                      | (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> })
                      | undefined;
                    if (!videoEl) {
                      const canvas = screenCanvasesRef.current.get(tile.identity) as
                        | (HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream })
                        | undefined;
                      if (canvas && typeof canvas.captureStream === "function") {
                        let proxy = pipProxyVideosRef.current.get(tile.identity) as
                          | (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> })
                          | undefined;
                        if (!proxy) {
                          proxy = document.createElement("video") as HTMLVideoElement & {
                            requestPictureInPicture?: () => Promise<unknown>;
                          };
                          proxy.muted = true;
                          proxy.playsInline = true;
                          proxy.autoplay = true;
                          pipProxyVideosRef.current.set(tile.identity, proxy);
                        }
                        if (!proxy.srcObject) {
                          proxy.srcObject = canvas.captureStream(30);
                        }
                        videoEl = proxy;
                      }
                    }
                    if (!videoEl) return;
                    void (async () => {
                      try {
                        if (docPip.pictureInPictureElement === videoEl) {
                          await docPip.exitPictureInPicture?.();
                        } else {
                          await videoEl.play?.().catch(() => {});
                          await videoEl.requestPictureInPicture?.();
                        }
                      } catch {
                        // ignore unsupported or denied PiP requests
                      }
                    })();
                  }}
                >
                  PiP
                </button>
              )}
            {tile.isLocal ? (
              <button
                type="button"
                className="media-tile-btn danger"
                aria-label="Stop screen share"
                title="Stop sharing screen"
                onClick={() => onToggleScreenShare(selectedAppAudio || undefined)}
              >
                <IconClose size={13} />
              </button>
            ) : (
              <button
                type="button"
                className="media-tile-btn"
                aria-label={`Stop watching ${tile.name}'s stream`}
                title="Stop watching stream"
                onClick={() => {
                  onSetScreenWatched(tile.identity, false);
                  if (state.spotlightIdentity === tile.identity) {
                    onSetSpotlight(null);
                  }
                }}
              >
                <IconClose size={13} />
              </button>
            )}
          </div>
        </div>
        <div className="media-tile-overlay-bottom">
          <div className="media-tile-name">
            <IconScreenShare size={12} />
            <span>{tile.isLocal ? "Your Screen" : `${tile.name}'s Screen`}</span>
          </div>
        </div>
      </div>
    );
  };

  const renderTileContent = (tile: ParticipantTile, isSpotlight = false) => {
    const showUnwatchedPrompt = !tile.isLocal && tile.screenSharing && !tile.screenWatched;
    const showVideoTrack = tile.camEnabled && Boolean(tile.videoTrack);
    const showNativeRemoteCam =
      tile.camEnabled && !tile.isLocal && !tile.videoTrack && Boolean(subscribeNativeVideoFrame);

    return (
      <div
        key={`${isSpotlight ? "spot-" : ""}${tile.identity}`}
        data-participant-identity={tile.isLocal ? undefined : tile.identity}
        ref={(el) => {
          if (tile.isLocal) return;
          const prev = tileElementsRef.current.get(tile.identity);
          if (prev && prev !== el) {
            observerRef.current?.unobserve(prev);
            visibleTilesRef.current.delete(tile.identity);
          }
          if (el) {
            tileElementsRef.current.set(tile.identity, el);
            observerRef.current?.observe(el);
          } else {
            tileElementsRef.current.delete(tile.identity);
            visibleTilesRef.current.delete(tile.identity);
          }
        }}
        className={`media-tile${tile.isSpeaking ? " speaking" : ""}${isSpotlight ? " spotlight" : ""}`}
      >
        {showVideoTrack && tile.videoTrack ? (
          <VideoTrackSurface
            track={tile.videoTrack}
            muted={tile.isLocal}
            mirror={tile.isLocal}
            className="media-video"
          />
        ) : showNativeRemoteCam ? (
          <NativeVideoCanvasSurface
            identity={tile.identity}
            kind="camera"
            className="media-video"
            subscribe={subscribeNativeVideoFrame!}
          />
        ) : (
          <div className="media-tile-placeholder">
            <span className="avatar lg">{userInitials(tile.name)}</span>
            {showUnwatchedPrompt && (
              <div className="media-watch-prompt">
                <span className="muted" style={{ fontSize: "0.82em" }}>
                  {tile.name} is sharing their screen
                </span>
                <button
                  type="button"
                  className="btn sm primary"
                  aria-label={`Watch ${tile.name}'s stream`}
                  onClick={() => {
                    onSetScreenWatched(tile.identity, true);
                    onSetSpotlight(tile.identity);
                  }}
                >
                  Watch Stream
                </button>
              </div>
            )}
          </div>
        )}

        <div className="media-tile-overlay-top">
          <div className="row-start" style={{ gap: "4px" }}>
            {tile.screenSharing && (
              <span className="media-pill live">
                <IconScreenShare size={12} /> {tile.isLocal ? "Sharing" : "Stream"}
              </span>
            )}
            {tile.camEnabled && (
              <span className="media-pill">
                <IconVideo size={12} />
              </span>
            )}
          </div>
          <div className="row-start" style={{ gap: "4px" }}>
            {showUnwatchedPrompt && (
              <button
                type="button"
                className="btn sm primary"
                aria-label={`Watch ${tile.name}'s stream`}
                onClick={() => {
                  onSetScreenWatched(tile.identity, true);
                  onSetSpotlight(tile.identity);
                }}
              >
                Watch
              </button>
            )}
          </div>
        </div>

        <div className="media-tile-overlay-bottom">
          <div className="media-tile-name">
            <span>{tile.name}{tile.isLocal ? " (You)" : ""}</span>
            {(tile.muted || tile.localMuted) && (
              <span className="media-pill danger" title={tile.localMuted ? "Muted locally" : "Microphone muted"}>
                <IconMicOff size={11} />
              </span>
            )}
          </div>

          {!tile.isLocal && (
            <div className="media-tile-volume-wrap">
              <button
                type="button"
                className={`media-tile-btn media-volume-trigger${tile.localMuted ? " danger" : ""}`}
                aria-label={`Volume controls for ${tile.name}`}
                aria-expanded={volumePopover?.identity === tile.identity}
                title="Participant volume"
                onClick={(e) => {
                  e.stopPropagation();
                  if (volumePopover?.identity === tile.identity) {
                    setVolumePopover(null);
                    return;
                  }
                  const rect = (e.currentTarget as HTMLButtonElement).getBoundingClientRect();
                  const popW = 236;
                  const popH = 128;
                  const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.right - popW));
                  const top = rect.top > popH + 16 ? rect.top - popH - 8 : Math.min(window.innerHeight - popH - 8, rect.bottom + 8);
                  setVolumePopover({ identity: tile.identity, top, left });
                }}
              >
                {tile.localMuted || tile.volume === 0 ? (
                  <IconVolumeOff size={13} />
                ) : (
                  <IconVolume size={13} />
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  const activeVolumeTile = volumePopover
    ? participants.find((p) => p.identity === volumePopover.identity) ?? null
    : null;
  const presetLabel = state.screenPreset === "1080p60" ? "1080p 60fps" : "720p 30fps";
  const headerStatus = getMediaHeaderStatus(state);

  return (
    <section className="media-stage" aria-label={`Media call: ${state.title}`}>
      <header className="chat-header">
        <div className="chat-header-left">
          {onToggleSidebar && (
            <button
              type="button"
              className={`icon-btn sidebar-toggle-btn ${sidebarOpen ? "active" : ""}`}
              title="Toggle Channels"
              aria-label="Toggle channels sidebar"
              onClick={onToggleSidebar}
            >
              <IconPanel size={16} />
            </button>
          )}
          <IconVideo size={18} />
          <span className="chat-header-title">{state.title || "Voice & Video"}</span>
          {state.isFederated && <span className="nav-tag">Federated</span>}
          {headerStatus.connectionPill && (
            headerStatus.connectionPill.tone === "warning" ? (
              <span className="trust-pill warning" role="status">
                {headerStatus.connectionPill.label}
              </span>
            ) : headerStatus.connectionPill.tone === "danger" ? (
              <span className="trust-pill danger" role="status">
                {headerStatus.connectionPill.label}
              </span>
            ) : (
              <span className="nav-tag">{headerStatus.connectionPill.label}</span>
            )
          )}
          {headerStatus.showE2eePill && (
            <span className="trust-pill verified" title="Audio and video are encrypted end-to-end">
              <IconLock size={11} /> End-to-End Encrypted
            </span>
          )}
          {headerStatus.showBlockedPill && (
            <span className="trust-pill danger" title={state.e2eeBlockedReason ?? undefined}>
              Encryption Blocked
            </span>
          )}
        </div>
        <div className="chat-header-actions">
          {hotkeyActiveLabel && (
            <span className="nav-tag" title="Global hotkey status">
              {hotkeyActiveLabel}
            </span>
          )}
          {onCloseStage && (
            <button
              type="button"
              className="btn sm"
              aria-label="Back to text chat"
              onClick={onCloseStage}
            >
              Chat
            </button>
          )}
        </div>
      </header>

      {state.e2eeBlockedReason && (
        <div className="trust-banner unverified" role="alert">
          <span>{state.e2eeBlockedReason}</span>
          {state.status === "error" && state.mode === "channel" && onReconnect && (
            <button type="button" className="btn sm primary" onClick={onReconnect}>
              Reconnect
            </button>
          )}
        </div>
      )}
      {!state.e2eeBlockedReason && state.error && (
        <div className="trust-banner unverified" role="alert">
          <span>Media error: {state.error}</span>
          {state.status === "error" && state.mode === "channel" && onReconnect && (
            <button type="button" className="btn sm primary" onClick={onReconnect}>
              Reconnect
            </button>
          )}
        </div>
      )}

      <div className="media-stage-body">
        {spotlightScreenTile && (
          <div className="media-spotlight-wrap">
            {renderScreenPreviewTile(spotlightScreenTile, true)}
          </div>
        )}
        {!spotlightScreenTile && spotlightParticipantTile && (
          <div className="media-spotlight-wrap">
            {renderTileContent(spotlightParticipantTile, true)}
          </div>
        )}
        <div
          className={`media-grid${hasSpotlight ? " filmstrip" : ""}`}
          style={hasSpotlight ? undefined : { gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))` }}
        >
          {participants.length === 0 ? (
            <div className="empty-state">
              <div style={{ fontWeight: 600 }}>
                {state.status === "connecting" ? "Connecting securely…" : "No active participants"}
              </div>
              <div className="muted" style={{ fontSize: "0.84em" }}>
                {state.camEnabled
                  ? "Starting local camera preview…"
                  : "Calls require end-to-end encryption before any audio or video is sent. You can still turn on your camera for a local preview."}
              </div>
            </div>
          ) : (
            <>
              {gridScreenTiles.map((tile) => renderScreenPreviewTile(tile, false))}
              {gridParticipants.map((tile) => renderTileContent(tile, false))}
            </>
          )}
        </div>
      </div>

      <footer className="media-dock" role="toolbar" aria-label="Call controls">
        <div className="media-dock-group">
          <span className={`media-pill${state.pttPressed ? " live" : ""}`}>
            {state.inputMode === "push_to_talk"
              ? state.pttPressed
                ? "PTT Talking"
                : "PTT Standby"
              : state.micEnabled
                ? "Mic On"
                : "Mic Muted"}
          </span>
        </div>

        <div className="media-dock-group">
          <button
            type="button"
            className={`media-ctrl-btn${!state.micEnabled ? " danger" : ""}`}
            aria-label={state.micEnabled ? "Mute microphone" : "Unmute microphone"}
            title={state.micEnabled ? "Mute microphone" : "Unmute microphone"}
            aria-pressed={!state.micEnabled}
            onClick={onToggleMic}
          >
            {state.micEnabled ? <IconMic size={18} /> : <IconMicOff size={18} />}
          </button>

          <button
            type="button"
            className={`media-ctrl-btn${state.deafened ? " danger" : ""}`}
            aria-label={state.deafened ? "Undeafen audio" : "Deafen audio"}
            title={state.deafened ? "Undeafen" : "Deafen"}
            aria-pressed={state.deafened}
            onClick={onToggleDeafen}
          >
            {state.deafened ? <IconHeadphonesOff size={18} /> : <IconVolume size={18} />}
          </button>

          <button
            type="button"
            className={`media-ctrl-btn${state.camEnabled ? " active" : ""}`}
            aria-label={state.camEnabled ? "Turn camera off" : "Turn camera on"}
            title={state.camEnabled ? "Stop camera" : "Start camera"}
            aria-pressed={state.camEnabled}
            onClick={onToggleCam}
          >
            {state.camEnabled ? <IconVideo size={18} /> : <IconVideoOff size={18} />}
          </button>

          {nativeCaps?.app_audio_loopback_supported && !state.screenSharing && (
            <select
              className="select"
              aria-label="Per-app audio capture target"
              title="Optional app audio to share with your screen"
              style={{ maxWidth: "180px", fontSize: "0.78em" }}
              value={selectedAppAudio}
              onFocus={refreshAudioApps}
              onPointerDown={refreshAudioApps}
              onChange={(e) => {
                const val = (e.target as HTMLSelectElement).value;
                setSelectedAppAudio(val);
                setPreferredAppAudioTargetId(val || null);
              }}
            >
              <option value="">No app audio (video only)</option>
              {audioAppsLoading && audioApps.length === 0 && (
                <option value="" disabled>
                  Loading apps…
                </option>
              )}
              {audioApps.map((app) => (
                <option key={app.id} value={app.id}>
                  {app.name}
                  {app.pid !== null ? ` (${app.pid})` : ""}
                </option>
              ))}
            </select>
          )}

          <div style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
            <button
              type="button"
              className={`media-ctrl-btn${state.screenSharing ? " active" : ""}`}
              aria-label={state.screenSharing ? "Stop screen share" : `Share screen (${presetLabel})`}
              title={state.screenSharing ? `Stop sharing (${presetLabel})` : `Share screen (${presetLabel})`}
              aria-pressed={state.screenSharing}
              onClick={() => onToggleScreenShare(selectedAppAudio || undefined)}
            >
              <IconScreenShare size={18} />
            </button>
            <select
              className="select"
              aria-label="Screen share quality preset"
              title="Screen share resolution and frame rate"
              style={{ fontSize: "0.75em", padding: "4px 6px", maxWidth: "90px" }}
              value={state.screenPreset ?? "720p30"}
              onChange={(e) => {
                const next = (e.target as HTMLSelectElement).value as "720p30" | "1080p60";
                onChangeScreenPreset?.(next);
              }}
            >
              <option value="720p30">720p30</option>
              <option value="1080p60">1080p60</option>
            </select>
          </div>

          <div className="media-devices-wrap">
            <button
              type="button"
              className={`media-ctrl-btn${showDevices ? " active" : ""}`}
              aria-label="Audio and video devices"
              aria-expanded={showDevices}
              title="Devices"
              onClick={() => {
                const next = !showDevices;
                setShowDevices(next);
                if (next) onRefreshDevices();
              }}
            >
              <IconSliders size={18} />
            </button>

            {showDevices && (
              <div
                className="media-popover devices"
                role="dialog"
                aria-label="Media device picker"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="row-between">
                  <strong style={{ fontSize: "0.86em" }}>Devices</strong>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Close device picker"
                    onClick={() => setShowDevices(false)}
                  >
                    <IconClose size={14} />
                  </button>
                </div>

                <label className="field">
                  <span className="field-label">Microphone</span>
                  <select
                    className="select"
                    aria-label="Microphone device"
                    value={
                      selectedInput === "Default" ||
                      devices.audioInputs.some((d) => d.deviceId === selectedInput)
                        ? selectedInput
                        : "Default"
                    }
                    onChange={(e) => {
                      const sel = e.target as HTMLSelectElement;
                      const label = sel.selectedOptions[0]?.textContent ?? sel.value;
                      onSelectInputDevice(sel.value, label);
                    }}
                  >
                    <option value="Default">Default</option>
                    {devices.audioInputs.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field">
                  <span className="field-label">Speaker / Output</span>
                  <select
                    className="select"
                    aria-label="Audio output device"
                    value={
                      selectedOutput === "Default" ||
                      devices.audioOutputs.some((d) => d.deviceId === selectedOutput)
                        ? selectedOutput
                        : "Default"
                    }
                    onChange={(e) => {
                      const sel = e.target as HTMLSelectElement;
                      const label = sel.selectedOptions[0]?.textContent ?? sel.value;
                      onSelectOutputDevice(sel.value, label);
                    }}
                  >
                    <option value="Default">Default</option>
                    {devices.audioOutputs.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field">
                  <span className="field-label">Camera</span>
                  <select
                    className="select"
                    aria-label="Camera device"
                    value={
                      selectedVideo === "Default" ||
                      devices.videoInputs.some((d) => d.deviceId === selectedVideo)
                        ? selectedVideo
                        : "Default"
                    }
                    onChange={(e) => {
                      const sel = e.target as HTMLSelectElement;
                      const label = sel.selectedOptions[0]?.textContent ?? sel.value;
                      onSelectVideoDevice(sel.value, label);
                    }}
                  >
                    <option value="Default">Default</option>
                    {devices.videoInputs.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </div>

          <button
            type="button"
            className="media-ctrl-btn disconnect"
            aria-label="Disconnect from call"
            title="Disconnect"
            onClick={onDisconnect}
          >
            <IconPhoneOff size={18} />
          </button>
        </div>
      </footer>

      {volumePopover && activeVolumeTile && (
        <div
          className="media-popover fixed-volume"
          role="dialog"
          aria-label={`Volume for ${activeVolumeTile.name}`}
          style={{ top: `${volumePopover.top}px`, left: `${volumePopover.left}px` }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="row-between">
            <span style={{ fontSize: "0.8em", fontWeight: 600 }}>
              {activeVolumeTile.name}
            </span>
            <span className="muted" style={{ fontSize: "0.78em" }}>
              {Math.round(activeVolumeTile.volume * 100)}%
              {activeVolumeTile.localMuted ? " (muted)" : ""}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={200}
            step={5}
            aria-label={`${activeVolumeTile.name} volume percentage`}
            value={Math.round(activeVolumeTile.volume * 100)}
            onInput={(e) =>
              onSetVolume(activeVolumeTile.identity, Number((e.target as HTMLInputElement).value) / 100)
            }
          />
          <div className="row-between">
            <button
              type="button"
              className={`btn sm${activeVolumeTile.localMuted ? " danger" : ""}`}
              aria-pressed={activeVolumeTile.localMuted}
              onClick={() => onSetLocalMute(activeVolumeTile.identity, !activeVolumeTile.localMuted)}
            >
              {activeVolumeTile.localMuted ? "Unmute locally" : "Mute locally"}
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => setVolumePopover(null)}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
