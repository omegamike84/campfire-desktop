import { useState } from "preact/hooks";
import {
  CUSTOM_PREFIX,
  MAX_UI_SCALE,
  MIN_UI_SCALE,
  PRESET_LABELS,
  PRESET_ORDER,
  REQUIRED_TOKENS,
  SYSTEM_PRESET,
  computeContrast,
  exportThemeJson,
  getPalette,
  isValidHexColor,
  parseCustomThemeJson,
  type CustomThemeEntry,
  type ThemePalette,
  type ThemeToken,
} from "../../themes";
import type { DesktopPreferences, PagerDoubleClickAction, UiMode } from "../../types";
import { formatThemeError, validateThemeDraft } from "./settingsHelpers";

interface AppearanceTabProps {
  prefs: DesktopPreferences;
  customThemes: Record<string, CustomThemeEntry>;
  onUpdatePrefs: (patch: Partial<DesktopPreferences>) => void;
  onSwitchUiMode?: (mode: UiMode) => void;
  onSaveCustomTheme: (entry: CustomThemeEntry) => void;
  onDeleteCustomTheme?: (id: string) => void;
}

const TOKEN_LABELS: Readonly<Record<ThemeToken, string>> = Object.freeze({
  bg_base: "Base Background",
  bg_surface: "Panel Surface",
  bg_elevated: "Elevated Surface",
  border: "Borders",
  text_primary: "Primary Text",
  text_muted: "Muted Text",
  accent: "Accent",
  accent_hover: "Accent Hover",
  success: "Success",
  warning: "Warning",
  danger: "Danger",
  mention_bg: "Mention Highlight",
  code_bg: "Code Background",
});

export function AppearanceTab({
  prefs,
  customThemes,
  onUpdatePrefs,
  onSwitchUiMode,
  onSaveCustomTheme,
  onDeleteCustomTheme,
}: AppearanceTabProps) {
  const [importText, setImportText] = useState("");
  const [themeMsg, setThemeMsg] = useState<string | null>(null);
  const [themeErr, setThemeErr] = useState<string | null>(null);

  const initialPalette = getPalette(prefs.theme_preset, customThemes);
  const [draftName, setDraftName] = useState(() => {
    const existing = customThemes[prefs.theme_preset];
    return existing ? existing.name : "My Custom Theme";
  });
  const [draftTokens, setDraftTokens] = useState<ThemePalette>({ ...initialPalette });
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadPresetIntoEditor = (presetId: string) => {
    const pal = getPalette(presetId, customThemes);
    setDraftTokens({ ...pal });
    const existing = customThemes[presetId];
    setDraftName(existing ? existing.name : `${PRESET_LABELS[presetId as keyof typeof PRESET_LABELS] ?? "System"} Copy`);
    setThemeErr(null);
    setThemeMsg("Loaded current colors into the editor below.");
  };

  const handleSaveDraft = () => {
    setThemeMsg(null);
    setThemeErr(null);
    const res = validateThemeDraft(draftName, draftTokens);
    if (!res.ok) {
      setThemeErr(formatThemeError(res.error));
      return;
    }
    const id = `${CUSTOM_PREFIX}${res.slug}`;
    onSaveCustomTheme({ id, slug: res.slug, name: res.name, tokens: res.tokens });
    onUpdatePrefs({ theme_preset: id });
    setThemeMsg(`Saved and applied "${res.name}".`);
  };

  const handleImport = () => {
    setThemeMsg(null);
    setThemeErr(null);
    const res = parseCustomThemeJson(importText);
    if (!res.ok) {
      setThemeErr(formatThemeError(res.error));
      return;
    }
    const id = `${CUSTOM_PREFIX}${res.slug}`;
    onSaveCustomTheme({ id, slug: res.slug, name: res.name, tokens: res.tokens });
    onUpdatePrefs({ theme_preset: id });
    setDraftName(res.name);
    setDraftTokens({ ...res.tokens });
    setThemeMsg(`Imported and applied "${res.name}".`);
    setImportText("");
  };

  const handleExport = () => {
    setThemeErr(null);
    try {
      const pal = getPalette(prefs.theme_preset, customThemes);
      const label = customThemes[prefs.theme_preset]?.name ?? (prefs.theme_preset.replace(CUSTOM_PREFIX, "") || "exported_theme");
      const json = exportThemeJson(label, pal);
      setImportText(json);
      setThemeMsg("Current theme exported below.");
    } catch (err) {
      setThemeErr(err instanceof Error ? err.message : String(err));
    }
  };

  const customList = Object.values(customThemes);
  const primaryContrast = computeContrast(draftTokens.text_primary, draftTokens.bg_surface);
  const mutedContrast = computeContrast(draftTokens.text_muted, draftTokens.bg_surface);
  const lowContrastWarning =
    primaryContrast > 0 && primaryContrast < 4.5
      ? `Low contrast: Primary Text on Panel Surface is ${primaryContrast.toFixed(1)}:1 (WCAG AA recommends ≥ 4.5:1).`
      : mutedContrast > 0 && mutedContrast < 3.0
        ? `Low contrast: Muted Text on Panel Surface is ${mutedContrast.toFixed(1)}:1 (recommend ≥ 3.0:1).`
        : null;

  return (
    <div className="stack" style={{ gap: "14px" }}>
      <div className="settings-section">
        <span className="settings-section-title">Window Layout &amp; Pager Mode</span>
        <div className="settings-grid">
          <div className="field">
            <span className="field-label">Interface Mode (Ctrl+Shift+P)</span>
            <div className="segmented" role="group" aria-label="Interface mode">
              <button
                type="button"
                className={`seg${prefs.ui_mode !== "pager" ? " active" : ""}`}
                onClick={() =>
                  onSwitchUiMode ? onSwitchUiMode("desktop") : onUpdatePrefs({ ui_mode: "desktop" })
                }
              >
                Desktop (3-Pane)
              </button>
              <button
                type="button"
                className={`seg${prefs.ui_mode === "pager" ? " active" : ""}`}
                onClick={() =>
                  onSwitchUiMode ? onSwitchUiMode("pager") : onUpdatePrefs({ ui_mode: "pager" })
                }
              >
                Pager (Buddy List)
              </button>
            </div>
          </div>

          <label className="field">
            <span className="field-label">Pager Double-Click / Enter Action</span>
            <select
              className="select"
              aria-label="Pager double-click action"
              value={prefs.pager_double_click_action || "pop_out"}
              onChange={(e) =>
                onUpdatePrefs({
                  pager_double_click_action: (e.target as HTMLSelectElement)
                    .value as PagerDoubleClickAction,
                })
              }
            >
              <option value="pop_out">Open scoped pop-out chat window</option>
              <option value="expand_desktop">Expand into Desktop Mode</option>
            </select>
          </label>
        </div>
        <span className="muted" style={{ fontSize: "0.78em" }}>
          Switching between Desktop and Pager Mode never drops active calls, WebSockets, or P2P transfers.
          Launch with <code>--pager</code> to start directly in compact buddy-list mode.
        </span>
      </div>

      <div className="settings-section">
        <span className="settings-section-title">Theme &amp; Display Size</span>
        <div className="settings-grid">
          <label className="field">
            <span className="field-label">Theme Preset (13-token JSON)</span>
            <select
              className="select"
              aria-label="Theme preset"
              value={prefs.theme_preset}
              onChange={(e) => {
                const nextId = (e.target as HTMLSelectElement).value;
                onUpdatePrefs({ theme_preset: nextId });
              }}
            >
              <option value={SYSTEM_PRESET}>System (Auto Dark / Light)</option>
              {PRESET_ORDER.map((id) => (
                <option key={id} value={id}>
                  {PRESET_LABELS[id]}
                </option>
              ))}
              {customList.map((ct) => (
                <option key={ct.id} value={ct.id}>
                  Custom: {ct.name}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span className="row-between">
              <span className="field-label">UI Scale ({prefs.ui_scale.toFixed(2)}×)</span>
              {Math.round(prefs.ui_scale * 100) !== 115 && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => onUpdatePrefs({ ui_scale: 1.15, ui_scale_v2: true })}
                >
                  Reset (1.15×)
                </button>
              )}
            </span>
            <input
              type="range"
              min={MIN_UI_SCALE}
              max={MAX_UI_SCALE}
              step={0.05}
              value={prefs.ui_scale}
              onInput={(e) =>
                onUpdatePrefs({
                  ui_scale: Number((e.target as HTMLInputElement).value),
                  ui_scale_v2: true,
                })
              }
            />
            <span className="row-between muted" style={{ fontSize: "0.75em" }}>
              <span>{Math.round(MIN_UI_SCALE * 100)}%</span>
              <span>115% (default)</span>
              <span>{Math.round(MAX_UI_SCALE * 100)}%</span>
            </span>
          </label>
        </div>

        <div className="pill-row">
          <button
            type="button"
            className="btn sm"
            onClick={() => loadPresetIntoEditor(prefs.theme_preset)}
          >
            Duplicate Current into Editor
          </button>
        </div>

        {customList.length > 0 && (
          <div className="stack" style={{ gap: "6px" }}>
            <span className="field-label">Saved Custom Themes</span>
            {customList.map((ct) => (
              <div key={ct.id} className="row-between device-row">
                <div className="row-start" style={{ gap: "8px" }}>
                  <strong>{ct.name}</strong>
                  {prefs.theme_preset === ct.id && (
                    <span className="trust-pill verified">Active</span>
                  )}
                </div>
                <div className="pill-row">
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      onUpdatePrefs({ theme_preset: ct.id });
                      setDraftName(ct.name);
                      setDraftTokens({ ...ct.tokens });
                    }}
                  >
                    Apply / Edit
                  </button>
                  {onDeleteCustomTheme && (
                    confirmDeleteId === ct.id ? (
                      <>
                        <button
                          type="button"
                          className="btn sm danger"
                          onClick={() => {
                            onDeleteCustomTheme(ct.id);
                            if (prefs.theme_preset === ct.id) {
                              onUpdatePrefs({ theme_preset: SYSTEM_PRESET });
                            }
                            setConfirmDeleteId(null);
                            setThemeMsg(`Deleted custom theme "${ct.name}".`);
                          }}
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn sm danger"
                        onClick={() => setConfirmDeleteId(ct.id)}
                      >
                        Delete
                      </button>
                    )
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Custom Theme Editor (13 Color Tokens)</span>
          <button type="button" className="btn sm primary" onClick={handleSaveDraft}>
            Save &amp; Apply Theme
          </button>
        </div>

        <label className="field">
          <span className="field-label">Theme Name (1–48 characters)</span>
          <input
            type="text"
            className="input"
            maxLength={48}
            value={draftName}
            onInput={(e) => setDraftName((e.target as HTMLInputElement).value)}
          />
        </label>

        <div className="token-editor-grid">
          {REQUIRED_TOKENS.map((tok) => {
            const val = draftTokens[tok];
            const safePickerVal = isValidHexColor(val) ? val : initialPalette[tok];
            return (
              <div key={tok} className="token-editor-row">
                <label className="field-label" htmlFor={`tok-hex-${tok}`}>
                  {TOKEN_LABELS[tok]}
                </label>
                <div className="row-start" style={{ gap: "6px" }}>
                  <input
                    type="color"
                    aria-label={`${TOKEN_LABELS[tok]} color picker`}
                    value={safePickerVal}
                    onInput={(e) => {
                      const next = (e.target as HTMLInputElement).value.toLowerCase();
                      setDraftTokens((prev) => ({ ...prev, [tok]: next }));
                    }}
                  />
                  <input
                    id={`tok-hex-${tok}`}
                    type="text"
                    className="input"
                    aria-label={`${TOKEN_LABELS[tok]} hex code`}
                    maxLength={7}
                    value={val}
                    onInput={(e) => {
                      const next = (e.target as HTMLInputElement).value.trim();
                      setDraftTokens((prev) => ({ ...prev, [tok]: next }));
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {lowContrastWarning && (
          <div className="alert alert-warning" role="status">
            {lowContrastWarning}
          </div>
        )}
        {themeErr && (
          <div className="alert alert-danger" role="alert">
            {themeErr}
          </div>
        )}
        {themeMsg && (
          <span className="muted" style={{ fontSize: "0.82em" }} role="status">
            {themeMsg}
          </span>
        )}
      </div>

      <div className="settings-section">
        <span className="settings-section-title">Custom Theme JSON (Import / Export)</span>
        <textarea
          className="textarea"
          rows={6}
          aria-label="Custom theme JSON"
          value={importText}
          onInput={(e) => setImportText((e.target as HTMLTextAreaElement).value)}
          placeholder='{"name":"My Theme","tokens":{"bg_base":"...","accent":"..."}}'
        />
        <div className="pill-row">
          <button type="button" className="btn sm" onClick={handleImport}>
            Import &amp; Apply
          </button>
          <button type="button" className="btn sm" onClick={handleExport}>
            Export Current
          </button>
        </div>
      </div>
    </div>
  );
}
