import { useState } from "preact/hooks";
import type { HotkeyStatus } from "../services/hotkeyService";
import type { MediaDeviceListDto } from "../services/mediaTransport";
import { isServerExcluded, sanitizeHiddenAppIds } from "../services/steamPresence";
import {
  CUSTOM_PREFIX,
  MAX_UI_SCALE,
  MIN_UI_SCALE,
  PRESET_LABELS,
  PRESET_ORDER,
  SYSTEM_PRESET,
  exportThemeJson,
  getPalette,
  parseCustomThemeJson,
  type CustomThemeEntry,
} from "../themes";
import type { DesktopPreferences, InputMode, RemoteActivity, SteamActivityVisibility } from "../types";
import { useEscapeKey } from "../utils/modal";
import { IconClose } from "./Icons";

interface SettingsAccountSummary {
  accountKey: string;
  serverName: string;
  serverUrl: string;
}

interface SettingsModalProps {
  prefs: DesktopPreferences;
  customThemes: Record<string, CustomThemeEntry>;
  accounts?: SettingsAccountSummary[];
  devices?: MediaDeviceListDto;
  hotkeyStatus?: HotkeyStatus;
  currentSteamActivity?: RemoteActivity | null;
  onRefreshDevices?: () => void;
  onUpdatePrefs: (patch: Partial<DesktopPreferences>) => void;
  onSaveCustomTheme: (entry: CustomThemeEntry) => void;
  onLockKeystore: () => void;
  onClose: () => void;
}

function formatThemeError(code: string): string {
  if (code === "invalid_json_type" || code === "invalid_json_syntax") {
    return "The pasted text is not valid JSON.";
  }
  if (code === "invalid_file_size") {
    return "Theme JSON must be non-empty and under 16 KiB.";
  }
  if (code === "root_must_be_object" || code === "invalid_schema_keys") {
    return 'Theme JSON must be an object with only "name" and "tokens".';
  }
  if (code === "forbidden_key" || code === "forbidden_token_key") {
    return "Theme JSON contains a disallowed property name.";
  }
  if (code === "invalid_name_type" || code === "invalid_name_length" || code === "invalid_name_chars") {
    return "Theme name must be 1–48 printable characters.";
  }
  if (code === "tokens_must_be_object" || code === "invalid_token_count") {
    return "Theme must define exactly 13 color tokens.";
  }
  if (code.startsWith("missing_token_")) {
    return `Missing required color token: ${code.slice("missing_token_".length).replaceAll("_", " ")}.`;
  }
  if (code.startsWith("invalid_token_type_") || code.startsWith("invalid_hex_")) {
    const tok = code.replace(/^invalid_(token_type|hex)_/, "").replaceAll("_", " ");
    return `Color value for "${tok}" must be a 6-digit hex code like #3457c9.`;
  }
  return "Theme JSON could not be validated.";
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

export function SettingsModal({
  prefs,
  customThemes,
  accounts = [],
  devices = { audioInputs: [], audioOutputs: [], videoInputs: [] },
  hotkeyStatus,
  currentSteamActivity,
  onRefreshDevices,
  onUpdatePrefs,
  onSaveCustomTheme,
  onLockKeystore,
  onClose,
}: SettingsModalProps) {
  useEscapeKey(onClose);
  const [importText, setImportText] = useState("");
  const [themeMsg, setThemeMsg] = useState<string | null>(null);
  const [hiddenAppsText, setHiddenAppsText] = useState(
    (prefs.steam_activity_hidden_app_ids ?? []).join(", "),
  );
  const [invalidAppTokens, setInvalidAppTokens] = useState<string[]>([]);

  const selectedInput = prefs.audio_input || prefs.input_device || "Default";
  const selectedOutput = prefs.audio_output || prefs.output_device || "Default";
  const selectedVideo = prefs.video_device || "Default";
  const excludedServers = prefs.steam_activity_excluded_servers ?? [];

  const handleImport = () => {
    setThemeMsg(null);
    const res = parseCustomThemeJson(importText);
    if (!res.ok) {
      setThemeMsg(formatThemeError(res.error));
      return;
    }
    const id = `${CUSTOM_PREFIX}${res.slug}`;
    onSaveCustomTheme({ id, slug: res.slug, name: res.name, tokens: res.tokens });
    onUpdatePrefs({ theme_preset: id });
    setThemeMsg(`Imported and applied "${res.name}".`);
    setImportText("");
  };

  const handleExport = () => {
    const pal = getPalette(prefs.theme_preset, customThemes);
    const json = exportThemeJson(prefs.theme_preset.replace(CUSTOM_PREFIX, "") || "exported_theme", pal);
    setImportText(json);
    setThemeMsg("Current theme exported below.");
  };

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Settings" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="modal-title">Settings</span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <div className="modal-body">
          <label className="field">
            <span className="field-label">Theme Preset (13-token JSON)</span>
            <select
              className="select"
              value={prefs.theme_preset}
              onChange={(e) => onUpdatePrefs({ theme_preset: (e.target as HTMLSelectElement).value })}
            >
              <option value={SYSTEM_PRESET}>System (Pager Dark / Light auto)</option>
              {PRESET_ORDER.map((id) => (
                <option key={id} value={id}>
                  {PRESET_LABELS[id]}
                </option>
              ))}
              {Object.values(customThemes).map((ct) => (
                <option key={ct.id} value={ct.id}>
                  Custom: {ct.name}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span className="field-label">UI Scale ({prefs.ui_scale.toFixed(2)}x)</span>
            <input
              type="range"
              min={MIN_UI_SCALE}
              max={MAX_UI_SCALE}
              step={0.05}
              value={prefs.ui_scale}
              onInput={(e) => onUpdatePrefs({ ui_scale: Number((e.target as HTMLInputElement).value) })}
            />
          </label>

          <div className="field">
            <span className="field-label">Custom Theme JSON (Import / Export)</span>
            <textarea
              className="textarea"
              rows={5}
              value={importText}
              onInput={(e) => setImportText((e.target as HTMLTextAreaElement).value)}
              placeholder='{"name":"My Theme","tokens":{"bg_base":"...","accent":"..."}}'
            />
            <div className="pill-row">
              <button type="button" className="btn sm" onClick={handleImport}>
                Import & Apply
              </button>
              <button type="button" className="btn sm" onClick={handleExport}>
                Export Current
              </button>
              {themeMsg && <span className="muted" style={{ fontSize: "0.82em" }}>{themeMsg}</span>}
            </div>
          </div>

          <div className="pill-row">
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={prefs.notifications_enabled}
                onChange={(e) => onUpdatePrefs({ notifications_enabled: (e.target as HTMLInputElement).checked })}
              />
              Desktop Notifications
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={prefs.hide_notification_previews}
                onChange={(e) => onUpdatePrefs({ hide_notification_previews: (e.target as HTMLInputElement).checked })}
              />
              Hide Previews
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={prefs.sounds_enabled}
                onChange={(e) => onUpdatePrefs({ sounds_enabled: (e.target as HTMLInputElement).checked })}
              />
              Sounds
            </label>
          </div>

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
                  value={prefs.ptt_binding}
                  onInput={(e) => onUpdatePrefs({ ptt_binding: (e.target as HTMLInputElement).value })}
                />
              </label>

              <label className="field">
                <span className="field-label">Mute Toggle Binding</span>
                <input
                  type="text"
                  className="input"
                  aria-label="Mute toggle hotkey binding"
                  placeholder="Unbound"
                  value={prefs.mute_binding}
                  onInput={(e) => onUpdatePrefs({ mute_binding: (e.target as HTMLInputElement).value })}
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
          </div>

          <div className="settings-section">
            <div className="row-between">
              <span className="settings-section-title">Steam Game Activity (Opt-In)</span>
              <span className={`trust-pill ${prefs.steam_activity_enabled ? "verified" : "archived"}`}>
                {prefs.steam_activity_enabled ? "On" : "Off by default"}
              </span>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={prefs.steam_activity_enabled}
                onChange={(e) =>
                  onUpdatePrefs({ steam_activity_enabled: (e.target as HTMLInputElement).checked })
                }
              />
              Detect running Steam games locally and share “Playing…” status
            </label>
            <div className="muted" style={{ fontSize: "0.78em" }}>
              Detection runs strictly offline on your computer using local Steam state — Campfire never contacts Steam servers.
            </div>

            <div className="settings-grid">
              <label className="field">
                <span className="field-label">Visibility</span>
                <select
                  className="select"
                  aria-label="Steam activity visibility"
                  disabled={!prefs.steam_activity_enabled}
                  value={prefs.steam_activity_visibility}
                  onChange={(e) =>
                    onUpdatePrefs({
                      steam_activity_visibility: (e.target as HTMLSelectElement)
                        .value as SteamActivityVisibility,
                    })
                  }
                >
                  <option value="friends_only">Friends only</option>
                  <option value="server">All connected servers &amp; friends (unless excluded below)</option>
                </select>
              </label>

              <label className="field">
                <span className="field-label">Hidden Steam App IDs (comma-separated)</span>
                <input
                  type="text"
                  className="input"
                  aria-label="Hidden Steam app IDs"
                  disabled={!prefs.steam_activity_enabled}
                  placeholder="e.g. 570, 730"
                  value={hiddenAppsText}
                  onInput={(e) => {
                    const raw = (e.target as HTMLInputElement).value;
                    setHiddenAppsText(raw);
                    const tokens = raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
                    const bad = tokens.filter((t) => {
                      const n = Number(t);
                      return !Number.isInteger(n) || n <= 0 || n > 2_147_483_647;
                    });
                    setInvalidAppTokens(bad);
                    const parsed = sanitizeHiddenAppIds(tokens.map((s) => Number(s)));
                    onUpdatePrefs({ steam_activity_hidden_app_ids: parsed });
                  }}
                />
                <span className="muted" style={{ fontSize: "0.74em" }}>
                  Find a game&apos;s numeric App ID in its Steam store URL (store.steampowered.com/app/<strong>ID</strong>).
                </span>
                {invalidAppTokens.length > 0 && (
                  <span style={{ fontSize: "0.74em", color: "var(--cf-danger)" }} role="alert">
                    Ignored invalid ID{invalidAppTokens.length === 1 ? "" : "s"}: {invalidAppTokens.join(", ")}
                  </span>
                )}
              </label>
            </div>

            {prefs.steam_activity_enabled && currentSteamActivity && (
              <div className="row-between" style={{ gap: "8px", fontSize: "0.82em" }}>
                <span className="muted">
                  Currently detected: <strong>{currentSteamActivity.title}</strong> (ID {currentSteamActivity.app_id})
                </span>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    const nextIds = sanitizeHiddenAppIds([
                      ...(prefs.steam_activity_hidden_app_ids ?? []),
                      currentSteamActivity.app_id,
                    ]);
                    setHiddenAppsText(nextIds.join(", "));
                    setInvalidAppTokens([]);
                    onUpdatePrefs({ steam_activity_hidden_app_ids: nextIds });
                  }}
                >
                  Hide current game
                </button>
              </div>
            )}

            {accounts.length > 0 && (
              <div className="field">
                <span className="field-label">Exclude Servers from Game Activity</span>
                <span className="muted" style={{ fontSize: "0.74em" }}>
                  Checked servers will NOT receive your game activity.
                </span>
                <div className="stack" style={{ gap: "2px" }}>
                  {accounts.map((acc) => {
                    const excluded = isServerExcluded(
                      { accountKey: acc.accountKey, serverUrl: acc.serverUrl, connected: true },
                      excludedServers,
                    );
                    return (
                      <label key={acc.accountKey} className="checkbox-row">
                        <input
                          type="checkbox"
                          disabled={!prefs.steam_activity_enabled}
                          checked={excluded}
                          onChange={(e) => {
                            const checked = (e.target as HTMLInputElement).checked;
                            const next = new Set(prefs.steam_activity_excluded_servers ?? []);
                            if (checked) {
                              next.add(acc.serverUrl);
                            } else {
                              for (const entry of [...next]) {
                                if (
                                  isServerExcluded(
                                    { accountKey: acc.accountKey, serverUrl: acc.serverUrl, connected: true },
                                    [entry],
                                  )
                                ) {
                                  next.delete(entry);
                                }
                              }
                            }
                            onUpdatePrefs({ steam_activity_excluded_servers: [...next] });
                          }}
                        />
                        {acc.serverName} ({acc.serverUrl})
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn danger" onClick={onLockKeystore}>
            Lock Keystore
          </button>
          <button type="button" className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
