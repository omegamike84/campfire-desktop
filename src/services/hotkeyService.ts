import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { InputMode } from "../types.ts";

export type HotkeyBackend =
  | "wayland-portal"
  | "x11-xinput2"
  | "windows-rawinput"
  | "macos-cgeventtap"
  | "none"
  | "unavailable";

export interface HotkeyStatus {
  backend: HotkeyBackend;
  active: boolean;
  pttBinding: string | null;
  muteBinding: string | null;
  error: string | null;
  explanation: string;
}

export interface HotkeyEventPayload {
  action: "ptt" | "mute" | string;
  pressed: boolean;
}

export interface HotkeyConfigureInput {
  enabled: boolean;
  inputMode: InputMode;
  pttBinding?: string;
  muteBinding?: string;
  pttReleaseDelayMs?: number;
}

export interface HotkeyServiceDeps {
  invokeFn?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  listenFn?: (
    event: string,
    handler: (ev: { payload: HotkeyEventPayload }) => void,
  ) => Promise<() => void>;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  onPttMicChange?: (enabled: boolean, pressed: boolean) => void;
  onMuteToggle?: () => void;
  onStatusChange?: (status: HotkeyStatus) => void;
}

interface RawHotkeyStatusDto {
  backend: string;
  active: boolean;
  ptt_binding: string | null;
  mute_binding: string | null;
  error: string | null;
}

export const DEFAULT_PTT_RELEASE_DELAY_MS = 150;

export function normalizeHotkeyStatus(raw: RawHotkeyStatusDto): HotkeyStatus {
  const b = (raw.backend || "none").toLowerCase();
  let backend: HotkeyBackend = "unavailable";
  if (
    b === "wayland-portal" ||
    b === "x11-xinput2" ||
    b === "windows-rawinput" ||
    b === "macos-cgeventtap" ||
    b === "none"
  ) {
    backend = b;
  } else if (b.includes("wayland")) {
    backend = "wayland-portal";
  } else if (b.includes("x11") || b.includes("xinput")) {
    backend = "x11-xinput2";
  } else if (b.includes("windows") || b.includes("rawinput")) {
    backend = "windows-rawinput";
  } else if (b.includes("mac") || b.includes("cg")) {
    backend = "macos-cgeventtap";
  }

  let explanation = "";
  if (raw.error) {
    explanation = raw.error;
  } else if (backend === "wayland-portal") {
    explanation = "Active via Wayland GlobalShortcuts portal.";
  } else if (backend === "x11-xinput2") {
    explanation = "Active via X11 XInput2 raw keyboard/mouse hooks.";
  } else if (backend === "windows-rawinput") {
    explanation = "Active via Windows RawInput background listener.";
  } else if (backend === "macos-cgeventtap") {
    explanation = "Active via macOS CGEventTap.";
  } else if (backend === "none" && !raw.active) {
    explanation = "Global hotkeys are inactive.";
  } else {
    explanation = "Global hotkey backend unavailable on this session.";
  }

  return {
    backend,
    active: Boolean(raw.active),
    pttBinding: raw.ptt_binding ?? null,
    muteBinding: raw.mute_binding ?? null,
    error: raw.error ?? null,
    explanation,
  };
}

export class HotkeyService {
  private readonly invokeFn: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  private readonly listenFn: (
    event: string,
    handler: (ev: { payload: HotkeyEventPayload }) => void,
  ) => Promise<() => void>;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (id: ReturnType<typeof setTimeout>) => void;
  private onPttMicChange?: (enabled: boolean, pressed: boolean) => void;
  private onMuteToggle?: () => void;
  private onStatusChange?: (status: HotkeyStatus) => void;

  private inputMode: InputMode = "voice_activity";
  private pttReleaseDelayMs = DEFAULT_PTT_RELEASE_DELAY_MS;
  private pttPressed = false;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private unlisten: (() => void) | null = null;
  private listeningPromise: Promise<void> | null = null;
  private cancelled = false;
  private configGen = 0;
  private status: HotkeyStatus = {
    backend: "none",
    active: false,
    pttBinding: null,
    muteBinding: null,
    error: null,
    explanation: "Global hotkeys are inactive.",
  };

  constructor(deps: HotkeyServiceDeps = {}) {
    this.invokeFn = deps.invokeFn ?? ((cmd, args) => invoke<any>(cmd, args));
    this.listenFn =
      deps.listenFn ??
      ((event, handler) => listen<HotkeyEventPayload>(event, handler));
    this.setTimeoutFn = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeoutFn = deps.clearTimeoutFn ?? ((id) => clearTimeout(id));
    this.onPttMicChange = deps.onPttMicChange;
    this.onMuteToggle = deps.onMuteToggle;
    this.onStatusChange = deps.onStatusChange;
  }

  setCallbacks(callbacks: {
    onPttMicChange?: (enabled: boolean, pressed: boolean) => void;
    onMuteToggle?: () => void;
    onStatusChange?: (status: HotkeyStatus) => void;
  }): void {
    this.onPttMicChange = callbacks.onPttMicChange;
    this.onMuteToggle = callbacks.onMuteToggle;
    this.onStatusChange = callbacks.onStatusChange;
  }

  getStatus(): HotkeyStatus {
    return { ...this.status };
  }

  isPttPressed(): boolean {
    return this.pttPressed;
  }

  private clearReleaseTimer(): void {
    if (this.releaseTimer !== null) {
      this.clearTimeoutFn(this.releaseTimer);
      this.releaseTimer = null;
    }
  }

  private releasePttIfPressed(): void {
    this.clearReleaseTimer();
    if (this.pttPressed) {
      this.pttPressed = false;
      this.onPttMicChange?.(false, false);
    }
  }

  private setStatus(next: HotkeyStatus): void {
    this.status = next;
    this.onStatusChange?.({ ...next });
  }

  async ensureListener(): Promise<void> {
    if (this.unlisten || this.listeningPromise || this.cancelled) return;
    this.listeningPromise = this.listenFn("campfire-hotkey", (ev) => {
      if (this.cancelled) return;
      this.handleEvent(ev.payload);
    })
      .then((unsub) => {
        this.listeningPromise = null;
        if (this.cancelled) {
          unsub();
          return;
        }
        this.unlisten = unsub;
      })
      .catch(() => {
        this.listeningPromise = null;
      });
    await this.listeningPromise;
  }

  handleEvent(payload: HotkeyEventPayload): void {
    if (!payload) return;
    if (payload.action === "mute") {
      if (payload.pressed) {
        this.onMuteToggle?.();
      }
      return;
    }
    if (payload.action !== "ptt") return;
    if (this.inputMode !== "push_to_talk") return;

    if (payload.pressed) {
      this.clearReleaseTimer();
      this.pttPressed = true;
      this.onPttMicChange?.(true, true);
    } else {
      this.clearReleaseTimer();
      const delay = Math.max(0, Math.min(2000, this.pttReleaseDelayMs));
      if (delay === 0) {
        this.pttPressed = false;
        this.onPttMicChange?.(false, false);
        return;
      }
      this.releaseTimer = this.setTimeoutFn(() => {
        this.releaseTimer = null;
        if (this.cancelled || this.inputMode !== "push_to_talk") return;
        this.pttPressed = false;
        this.onPttMicChange?.(false, false);
      }, delay);
    }
  }

  async refreshStatus(): Promise<HotkeyStatus> {
    const gen = this.configGen;
    try {
      const raw = await this.invokeFn<RawHotkeyStatusDto>("hotkeys_get_status");
      const normalized = normalizeHotkeyStatus(raw);
      if (gen === this.configGen && !this.cancelled) {
        this.setStatus(normalized);
      }
      return normalized;
    } catch (err) {
      const fallback: HotkeyStatus = {
        backend: "unavailable",
        active: false,
        pttBinding: null,
        muteBinding: null,
        error: err instanceof Error ? err.message : String(err),
        explanation: err instanceof Error ? err.message : "Global hotkey backend unavailable.",
      };
      if (gen === this.configGen && !this.cancelled) {
        this.setStatus(fallback);
      }
      return fallback;
    }
  }

  async configure(cfg: HotkeyConfigureInput): Promise<HotkeyStatus> {
    const gen = ++this.configGen;
    this.cancelled = false;
    this.inputMode = cfg.inputMode;
    this.pttReleaseDelayMs =
      typeof cfg.pttReleaseDelayMs === "number" && Number.isFinite(cfg.pttReleaseDelayMs)
        ? Math.max(0, Math.min(2000, Math.round(cfg.pttReleaseDelayMs)))
        : DEFAULT_PTT_RELEASE_DELAY_MS;

    if (this.inputMode !== "push_to_talk") {
      this.releasePttIfPressed();
    }

    // Sync lock-free Rust native audio PTT gate directly (zero-latency path).
    void this.invokeFn("media_native_audio_configure_ptt", {
      pttMode: this.inputMode === "push_to_talk",
      releaseDelayMs: this.pttReleaseDelayMs,
    }).catch(() => {});

    const ptt = cfg.pttBinding?.trim() || "";
    const mute = cfg.muteBinding?.trim() || "";
    const wantsActive = cfg.enabled && Boolean(ptt || mute);

    if (!wantsActive) {
      return this.stop();
    }

    await this.ensureListener();
    if (gen !== this.configGen || this.cancelled) {
      return this.getStatus();
    }
    try {
      const raw = await this.invokeFn<RawHotkeyStatusDto>("hotkeys_configure", {
        config: {
          enabled: true,
          ptt_binding: ptt || null,
          mute_binding: mute || null,
        },
      });
      if (gen !== this.configGen || this.cancelled) {
        // A newer stop()/dispose()/configure() ran while this IPC call was in flight.
        if (this.cancelled) {
          void this.invokeFn("hotkeys_stop").catch(() => {});
        }
        return this.getStatus();
      }
      const normalized = normalizeHotkeyStatus(raw);
      this.setStatus(normalized);
      return normalized;
    } catch (err) {
      this.releasePttIfPressed();
      const status: HotkeyStatus = {
        backend: "unavailable",
        active: false,
        pttBinding: ptt || null,
        muteBinding: mute || null,
        error: err instanceof Error ? err.message : String(err),
        explanation: err instanceof Error ? err.message : "Failed configuring global hotkeys.",
      };
      if (gen === this.configGen && !this.cancelled) {
        this.setStatus(status);
      }
      return status;
    }
  }

  async stop(): Promise<HotkeyStatus> {
    const gen = ++this.configGen;
    this.releasePttIfPressed();
    try {
      const raw = await this.invokeFn<RawHotkeyStatusDto>("hotkeys_stop");
      const normalized = normalizeHotkeyStatus(raw);
      if (gen === this.configGen) {
        this.setStatus(normalized);
      }
      return normalized;
    } catch {
      const status: HotkeyStatus = {
        backend: "none",
        active: false,
        pttBinding: null,
        muteBinding: null,
        error: null,
        explanation: "Global hotkeys are inactive.",
      };
      if (gen === this.configGen) {
        this.setStatus(status);
      }
      return status;
    }
  }

  dispose(): void {
    this.configGen += 1;
    this.cancelled = true;
    this.releasePttIfPressed();
    if (this.unlisten) {
      this.unlisten();
      this.unlisten = null;
    }
    void this.invokeFn("hotkeys_stop").catch(() => {});
  }
}
