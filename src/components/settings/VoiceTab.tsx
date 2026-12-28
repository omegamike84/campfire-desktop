import { useEffect, useRef, useState } from "preact/hooks";
import type { HotkeyStatus } from "../../services/hotkeyService";
import type { MediaDeviceListDto } from "../../services/mediaTransport";
import {
  getNativeMediaCapabilities,
  type NativeMediaCapabilitiesDto,
} from "../../services/nativeMediaBridge";
import type { DesktopPreferences, InputMode } from "../../types";
import { readAudioProcessingPrefs, saveAudioProcessingPrefs } from "./settingsHelpers";

interface VoiceTabProps {
  prefs: DesktopPreferences;
  devices: MediaDeviceListDto;
  hotkeyStatus?: HotkeyStatus;
  onRefreshDevices?: () => void;
  onUpdatePrefs: (patch: Partial<DesktopPreferences>) => void;
}

function formatHotkeyBackendLabel(backend: HotkeyStatus["backend"]): string {
  switch (backend) {
    case "wayland-portal":
      return "Wayland Portal";
    case "x11-xinput2":
      return "X11 Global Keys";
    case "windows-rawinput":
      return "Windows Global Keys";
    case "macos-cgeventtap":
      return "macOS Global Keys";
    case "none":
      return "Inactive";
    case "unavailable":
      return "Unavailable";
  }
}

export function VoiceTab({
  prefs,
  devices,
  hotkeyStatus,
  onRefreshDevices,
  onUpdatePrefs,
}: VoiceTabProps) {
  const selectedInput = prefs.audio_input || prefs.input_device || "Default";
  const selectedOutput = prefs.audio_output || prefs.output_device || "Default";
  const selectedVideo = prefs.video_device || "Default";

  const [pttDraft, setPttDraft] = useState(prefs.ptt_binding);
  const [muteDraft, setMuteDraft] = useState(prefs.mute_binding);
  const [processing, setProcessing] = useState(() => readAudioProcessingPrefs());
  const [nativeCaps, setNativeCaps] = useState<NativeMediaCapabilitiesDto | null>(null);

  const pttTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const muteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pttLatestRef = useRef(prefs.ptt_binding);
  const muteLatestRef = useRef(prefs.mute_binding);
  const pttDirtyRef = useRef(false);
  const muteDirtyRef = useRef(false);
  const onUpdatePrefsRef = useRef(onUpdatePrefs);

  onUpdatePrefsRef.current = onUpdatePrefs;

  useEffect(() => {
    onRefreshDevices?.();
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

  useEffect(() => {
    setPttDraft(prefs.ptt_binding);
    pttLatestRef.current = prefs.ptt_binding;
    pttDirtyRef.current = false;
  }, [prefs.ptt_binding]);

  useEffect(() => {
    setMuteDraft(prefs.mute_binding);
    muteLatestRef.current = prefs.mute_binding;
    muteDirtyRef.current = false;
  }, [prefs.mute_binding]);

  useEffect(() => {
    return () => {
      const patch: Partial<DesktopPreferences> = {};
      if (pttTimerRef.current) {
        clearTimeout(pttTimerRef.current);
        pttTimerRef.current = null;
      }
      if (pttDirtyRef.current) {
        patch.ptt_binding = pttLatestRef.current;
        pttDirtyRef.current = false;
      }
      if (muteTimerRef.current) {
        clearTimeout(muteTimerRef.current);
        muteTimerRef.current = null;
      }
      if (muteDirtyRef.current) {
        patch.mute_binding = muteLatestRef.current;
        muteDirtyRef.current = false;
      }
      if (Object.keys(patch).length > 0) {
        onUpdatePrefsRef.current(patch);
      }
    };
  }, []);

  const updateProcessing = (patch: Partial<typeof processing>) => {
    const next = { ...processing, ...patch };
    setProcessing(next);
    saveAudioProcessingPrefs(next);
  };

  return (
    <div className="stack" style={{ gap: "14px" }}>
      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Voice, Devices &amp; Global Hotkeys</span>
          {onRefreshDevices && (
            <button type="button" className="btn sm" onClick={onRefreshDevices}>
              Refresh Devices
            </button>
          )}
        </div>

        <div className="settings-grid">
          <label className="field">
            <span className="field-label">Microphone</span>
            <select
              className="select"
              aria-label="Preferred microphone"
              value={selectedInput}
              onChange={(e) => {
                const val = (e.target as HTMLSelectElement).value;
                onUpdatePrefs({ input_device: val, audio_input: val });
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
            <span className="field-label">Output / Speakers</span>
            <select
              className="select"
              aria-label="Preferred audio output"
              value={selectedOutput}
              onChange={(e) => {
                const val = (e.target as HTMLSelectElement).value;
                onUpdatePrefs({ output_device: val, audio_output: val });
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
              aria-label="Preferred camera"
              value={selectedVideo}
              onChange={(e) => {
                const val = (e.target as HTMLSelectElement).value;
                onUpdatePrefs({ video_device: val });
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

          <label className="field">
            <span className="field-label">Input Mode</span>
            <select
              className="select"
              aria-label="Voice input mode"
              value={prefs.input_mode}
              onChange={(e) =>
                onUpdatePrefs({ input_mode: (e.target as HTMLSelectElement).value as InputMode })
              }
            >
              <option value="voice_activity">Voice Activity</option>
              <option value="push_to_talk">Push-to-Talk (PTT)</option>
            </select>
          </label>

          <label className="field">
            <span className="field-label">PTT Binding (e.g. Ctrl+Space, Mouse4)</span>
            <input
              type="text"
              className="input"
              aria-label="Push-to-talk hotkey binding"
              placeholder="Unbound"
              value={pttDraft}
              onInput={(e) => {
                const val = (e.target as HTMLInputElement).value;
                setPttDraft(val);
                pttLatestRef.current = val;
                pttDirtyRef.current = true;
                if (pttTimerRef.current) clearTimeout(pttTimerRef.current);
                pttTimerRef.current = setTimeout(() => {
                  pttTimerRef.current = null;
                  pttDirtyRef.current = false;
                  onUpdatePrefsRef.current({ ptt_binding: val });
                }, 250);
              }}
            />
          </label>

          <label className="field">
            <span className="field-label">Mute Toggle Binding</span>
            <input
              type="text"
              className="input"
              aria-label="Mute toggle hotkey binding"
              placeholder="Unbound"
              value={muteDraft}
              onInput={(e) => {
                const val = (e.target as HTMLInputElement).value;
                setMuteDraft(val);
                muteLatestRef.current = val;
                muteDirtyRef.current = true;
                if (muteTimerRef.current) clearTimeout(muteTimerRef.current);
                muteTimerRef.current = setTimeout(() => {
                  muteTimerRef.current = null;
                  muteDirtyRef.current = false;
                  onUpdatePrefsRef.current({ mute_binding: val });
                }, 250);
              }}
            />
          </label>
        </div>

        <label className="field">
          <span className="field-label">
            PTT Release Delay ({prefs.ptt_release_delay_ms} ms)
          </span>
          <input
            type="range"
            min={0}
            max={1000}
            step={25}
            value={prefs.ptt_release_delay_ms}
            onInput={(e) =>
              onUpdatePrefs({ ptt_release_delay_ms: Number((e.target as HTMLInputElement).value) })
            }
          />
        </label>

        {hotkeyStatus && (
          <div className="row-start" style={{ gap: "8px", fontSize: "0.82em" }}>
            <span
              className={`trust-pill ${
                hotkeyStatus.active
                  ? "verified"
                  : hotkeyStatus.backend === "unavailable"
                    ? "warning"
                    : "archived"
              }`}
            >
              {formatHotkeyBackendLabel(hotkeyStatus.backend)}
            </span>
            <span className="muted">{hotkeyStatus.explanation}</span>
          </div>
        )}

        {nativeCaps && (
          <div
            className="row-start"
            style={{ gap: "8px", fontSize: "0.78em", flexWrap: "wrap" }}
            aria-label="Native media bridge capabilities"
          >
            <span className="muted" style={{ fontWeight: 600 }}>
              Native Media Bridge:
            </span>
            <span
              className={`trust-pill ${nativeCaps.native_livekit_available ? "verified" : "archived"}`}
              title={
                nativeCaps.native_livekit_available
                  ? (nativeCaps.native_livekit_path ?? "Native LiveKit FFI loaded")
                  : (nativeCaps.native_livekit_error ?? "Using WebRTC JS fallback")
              }
            >
              {nativeCaps.native_livekit_available ? "LiveKit FFI Ready" : "LiveKit FFI Unavailable"}
            </span>
            <span className="nav-tag">
              App Audio:{" "}
              {nativeCaps.app_audio_loopback_supported
                ? nativeCaps.app_audio_backend || "Supported"
                : "Unavailable"}
            </span>
            <span className="nav-tag">
              Capture: {nativeCaps.capture_backend || "browser"}
            </span>
          </div>
        )}
      </div>

      <div className="settings-section">
        <span className="settings-section-title">Audio Processing</span>
        <div className="stack" style={{ gap: "6px" }}>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={processing.echoCancellation}
              onChange={(e) =>
                updateProcessing({ echoCancellation: (e.target as HTMLInputElement).checked })
              }
            />
            Echo cancellation (reduces speaker feedback into your mic)
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={processing.noiseSuppression}
              onChange={(e) =>
                updateProcessing({ noiseSuppression: (e.target as HTMLInputElement).checked })
              }
            />
            Noise suppression (filters background fans and keyboard clicks)
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={processing.autoGainControl}
              onChange={(e) =>
                updateProcessing({ autoGainControl: (e.target as HTMLInputElement).checked })
              }
            />
            Automatic gain control (evens out quiet and loud mic volume)
          </label>
        </div>
        <div className="muted" style={{ fontSize: "0.78em" }}>
          Changes apply the next time you join a voice channel or call.
        </div>
      </div>
    </div>
  );
}
