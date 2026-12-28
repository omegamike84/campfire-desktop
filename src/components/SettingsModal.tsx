import { useState } from "preact/hooks";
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
import type { DesktopPreferences } from "../types";
import { useEscapeKey } from "../utils/modal";
import { IconClose } from "./Icons";

interface SettingsModalProps {
  prefs: DesktopPreferences;
  customThemes: Record<string, CustomThemeEntry>;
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

export function SettingsModal({
  prefs,
  customThemes,
  onUpdatePrefs,
  onSaveCustomTheme,
  onLockKeystore,
  onClose,
}: SettingsModalProps) {
  useEscapeKey(onClose);
  const [importText, setImportText] = useState("");
  const [themeMsg, setThemeMsg] = useState<string | null>(null);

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

          <p className="muted" style={{ margin: 0, fontSize: "0.8em" }}>
            Audio/Video device routing, global hotkeys, and full server management are coming soon.
          </p>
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
