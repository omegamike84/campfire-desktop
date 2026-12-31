/**
 * Canonical 13-token JSON theme system for Campfire Desktop.
 * Matches campfire-web/src/themes.js and Godot ThemeManager 1:1,
 * plus Pager presets (8: pager_dark, 9: pager_light) and `system` auto-follow.
 */

export const SYSTEM_PRESET = "system" as const;
export const DEFAULT_PRESET = SYSTEM_PRESET;
export const CUSTOM_PREFIX = "custom:";
export const MAX_THEME_FILE_BYTES = 16384;
export const MAX_THEME_NAME_LEN = 48;
export const DEFAULT_UI_SCALE = 1.15;
export const MIN_UI_SCALE = 0.9;
export const MAX_UI_SCALE = 1.75;

export const REQUIRED_TOKENS = [
  "bg_base",
  "bg_surface",
  "bg_elevated",
  "border",
  "text_primary",
  "text_muted",
  "accent",
  "accent_hover",
  "success",
  "warning",
  "danger",
  "mention_bg",
  "code_bg",
] as const;

export type ThemeToken = (typeof REQUIRED_TOKENS)[number];
export type ThemePalette = Record<ThemeToken, string>;

export const PRESET_ORDER = [
  "campfire_dark",
  "light",
  "terminal",
  "darcula",
  "hacker",
  "tango_dark",
  "tango_light",
  "pager_dark",
  "pager_light",
] as const;

export type BuiltinPresetId = (typeof PRESET_ORDER)[number];
export type ThemeSelectionId = typeof SYSTEM_PRESET | BuiltinPresetId | `${typeof CUSTOM_PREFIX}${string}`;

export const PRESET_LABELS: Readonly<Record<BuiltinPresetId, string>> = Object.freeze({
  campfire_dark: "Campfire Dark",
  light: "Light",
  terminal: "Terminal",
  darcula: "Darcula",
  hacker: "Hacker",
  tango_dark: "Tango Dark",
  tango_light: "Tango Light",
  pager_dark: "Pager Dark",
  pager_light: "Pager Light",
});

export const PRESETS: Readonly<Record<BuiltinPresetId, Readonly<ThemePalette>>> = Object.freeze({
  campfire_dark: Object.freeze({
    bg_base: "#171412",
    bg_surface: "#211c18",
    bg_elevated: "#2d2620",
    border: "#3f342b",
    text_primary: "#f5ede4",
    text_muted: "#a89888",
    accent: "#ea8942",
    accent_hover: "#f59d5c",
    success: "#63b36d",
    warning: "#e6b44c",
    danger: "#f27d72",
    mention_bg: "#472c18",
    code_bg: "#110e0c",
  }),
  light: Object.freeze({
    bg_base: "#f4f1ec",
    bg_surface: "#ffffff",
    bg_elevated: "#ebe6de",
    border: "#d2c9bc",
    text_primary: "#1e1a16",
    text_muted: "#5e544a",
    accent: "#a3460c",
    accent_hover: "#873909",
    success: "#246b28",
    warning: "#8a5000",
    danger: "#b82222",
    mention_bg: "#fde4cf",
    code_bg: "#e6e0d6",
  }),
  terminal: Object.freeze({
    bg_base: "#070b07",
    bg_surface: "#0d140d",
    bg_elevated: "#132013",
    border: "#1f4722",
    text_primary: "#7cff8b",
    text_muted: "#4bb859",
    accent: "#3dff58",
    accent_hover: "#85ff96",
    success: "#3dff58",
    warning: "#c8e636",
    danger: "#ff6b6b",
    mention_bg: "#17331a",
    code_bg: "#040704",
  }),
  darcula: Object.freeze({
    bg_base: "#232526",
    bg_surface: "#2b2b2b",
    bg_elevated: "#3c3f41",
    border: "#4e5254",
    text_primary: "#c7d2de",
    text_muted: "#aeb6be",
    accent: "#8bb8dc",
    accent_hover: "#a3c9e6",
    success: "#94c47d",
    warning: "#d1c94c",
    danger: "#f59895",
    mention_bg: "#214283",
    code_bg: "#1e1f22",
  }),
  hacker: Object.freeze({
    bg_base: "#080c10",
    bg_surface: "#0e151d",
    bg_elevated: "#15202b",
    border: "#1e3a4c",
    text_primary: "#00ffaa",
    text_muted: "#5ab3a0",
    accent: "#00d4ff",
    accent_hover: "#5ce1ff",
    success: "#00e676",
    warning: "#ffca28",
    danger: "#ff6b8b",
    mention_bg: "#0e2f3d",
    code_bg: "#05080b",
  }),
  tango_dark: Object.freeze({
    bg_base: "#1e2224",
    bg_surface: "#2e3436",
    bg_elevated: "#3b4244",
    border: "#555753",
    text_primary: "#eeeeec",
    text_muted: "#babdb6",
    accent: "#fc9a32",
    accent_hover: "#fdb863",
    success: "#73d216",
    warning: "#edd400",
    danger: "#f79494",
    mention_bg: "#4d3515",
    code_bg: "#171a1c",
  }),
  tango_light: Object.freeze({
    bg_base: "#eeeeec",
    bg_surface: "#fbfbfa",
    bg_elevated: "#e2e2df",
    border: "#babdb6",
    text_primary: "#2e3436",
    text_muted: "#50524e",
    accent: "#9e4400",
    accent_hover: "#873a00",
    success: "#316e00",
    warning: "#785d00",
    danger: "#a40000",
    mention_bg: "#fce9c6",
    code_bg: "#dededa",
  }),
  pager_dark: Object.freeze({
    bg_base: "#0f1015",
    bg_surface: "#17181f",
    bg_elevated: "#1e202a",
    border: "#2b2e3a",
    text_primary: "#eceef4",
    text_muted: "#8b90a0",
    accent: "#6c8cff",
    accent_hover: "#829dff",
    success: "#3dd68c",
    warning: "#e5a93c",
    danger: "#ef5d5d",
    mention_bg: "#1e243a",
    code_bg: "#14161c",
  }),
  pager_light: Object.freeze({
    bg_base: "#fafbfc",
    bg_surface: "#f1f2f6",
    bg_elevated: "#ffffff",
    border: "#d1d5dc",
    text_primary: "#181b24",
    text_muted: "#5c6374",
    accent: "#3354c7",
    accent_hover: "#2946ad",
    success: "#167447",
    warning: "#8a5900",
    danger: "#b82b2b",
    mention_bg: "#eef2fc",
    code_bg: "#e4e7ee",
  }),
});

export interface CustomThemeEntry {
  id: string;
  slug: string;
  name: string;
  tokens: ThemePalette;
}

export type ThemeValidationResult =
  | { ok: true; name: string; slug: string; tokens: ThemePalette }
  | { ok: false; error: string };

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SLUG_STRIP_RE = /[^a-z0-9_-]+/g;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const STORAGE_KEY_PRESET = "campfire_desktop_theme_preset";
const STORAGE_KEY_CUSTOM = "campfire_desktop_custom_themes";
const STORAGE_KEY_SCALE = "campfire_desktop_ui_scale";
const STORAGE_KEY_SCALE_V2 = "campfire_desktop_ui_scale_v2";

export function isValidHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR_RE.test(value);
}

export function slugifyThemeName(rawName: unknown): string {
  let s = String(rawName ?? "").trim().toLowerCase().replaceAll(" ", "_");
  s = s.replace(SLUG_STRIP_RE, "");
  while (s.startsWith("-") || s.startsWith("_")) s = s.slice(1);
  while (s.endsWith("-") || s.endsWith("_")) s = s.slice(0, -1);
  if (!s || FORBIDDEN_KEYS.has(s)) s = "custom_theme";
  return s.slice(0, 40);
}

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Strict data-only JSON schema validator matching Campfire's 13-token schema.
 * Accepts ONLY {"name": string, "tokens": {exact 13 REQUIRED_TOKENS -> "#RRGGBB"}}.
 * Guards against prototype pollution and control characters.
 */
export function validateCustomTheme(data: unknown): ThemeValidationResult {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { ok: false, error: "root_must_be_object" };
  }
  const obj = data as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.some((k) => FORBIDDEN_KEYS.has(k))) {
    return { ok: false, error: "forbidden_key" };
  }
  if (keys.length !== 2 || !Object.hasOwn(obj, "name") || !Object.hasOwn(obj, "tokens")) {
    return { ok: false, error: "invalid_schema_keys" };
  }
  if (typeof obj.name !== "string") {
    return { ok: false, error: "invalid_name_type" };
  }
  const rawName = obj.name.trim();
  if (rawName.length === 0 || rawName.length > MAX_THEME_NAME_LEN) {
    return { ok: false, error: "invalid_name_length" };
  }
  if (hasControlChars(rawName)) {
    return { ok: false, error: "invalid_name_chars" };
  }
  const rawTokens = obj.tokens;
  if (rawTokens === null || typeof rawTokens !== "object" || Array.isArray(rawTokens)) {
    return { ok: false, error: "tokens_must_be_object" };
  }
  const tokObj = rawTokens as Record<string, unknown>;
  const tokenKeys = Object.keys(tokObj);
  if (tokenKeys.some((k) => FORBIDDEN_KEYS.has(k))) {
    return { ok: false, error: "forbidden_token_key" };
  }
  if (tokenKeys.length !== REQUIRED_TOKENS.length) {
    return { ok: false, error: "invalid_token_count" };
  }
  const cleanTokens = Object.create(null) as ThemePalette;
  for (const tok of REQUIRED_TOKENS) {
    if (!Object.hasOwn(tokObj, tok)) {
      return { ok: false, error: `missing_token_${tok}` };
    }
    const tv = tokObj[tok];
    if (typeof tv !== "string") {
      return { ok: false, error: `invalid_token_type_${tok}` };
    }
    const hexVal = tv.trim().toLowerCase();
    if (!isValidHexColor(hexVal)) {
      return { ok: false, error: `invalid_hex_${tok}` };
    }
    cleanTokens[tok] = hexVal;
  }
  // Convert to a plain object with own enumerable keys for JSON serialization.
  const plainTokens: ThemePalette = {
    bg_base: cleanTokens.bg_base,
    bg_surface: cleanTokens.bg_surface,
    bg_elevated: cleanTokens.bg_elevated,
    border: cleanTokens.border,
    text_primary: cleanTokens.text_primary,
    text_muted: cleanTokens.text_muted,
    accent: cleanTokens.accent,
    accent_hover: cleanTokens.accent_hover,
    success: cleanTokens.success,
    warning: cleanTokens.warning,
    danger: cleanTokens.danger,
    mention_bg: cleanTokens.mention_bg,
    code_bg: cleanTokens.code_bg,
  };
  return {
    ok: true,
    name: rawName,
    slug: slugifyThemeName(rawName),
    tokens: plainTokens,
  };
}

function srgbChannelToLinear(c: number): number {
  const n = c / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  if (!isValidHexColor(hex)) return 0;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return 0.2126 * srgbChannelToLinear(r) + 0.7152 * srgbChannelToLinear(g) + 0.0722 * srgbChannelToLinear(b);
}

export function computeContrast(fgHex: string, bgHex: string): number {
  const fg = String(fgHex ?? "").trim();
  const bg = String(bgHex ?? "").trim();
  if (!isValidHexColor(fg) || !isValidHexColor(bg)) return 0;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function tokenToCssVar(token: ThemeToken): string {
  return `--cf-${token.replaceAll("_", "-")}`;
}

export function clampUiScale(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  return Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, Math.round(value * 100) / 100));
}

export function resolveSystemPreset(prefersLight?: boolean): BuiltinPresetId {
  if (typeof prefersLight === "boolean") {
    return prefersLight ? "pager_light" : "pager_dark";
  }
  const mq = globalThis.window?.matchMedia?.("(prefers-color-scheme: light)");
  return mq?.matches ? "pager_light" : "pager_dark";
}

export function resolvePresetId(
  selectionId: string,
  customThemes: Record<string, CustomThemeEntry> = {},
  prefersLight?: boolean,
): string {
  if (selectionId === SYSTEM_PRESET) {
    return resolveSystemPreset(prefersLight);
  }
  if (Object.hasOwn(PRESETS, selectionId)) {
    return selectionId;
  }
  if (
    selectionId.startsWith(CUSTOM_PREFIX) &&
    !FORBIDDEN_KEYS.has(selectionId) &&
    Object.hasOwn(customThemes, selectionId) &&
    customThemes[selectionId]?.tokens
  ) {
    return selectionId;
  }
  return resolveSystemPreset(prefersLight);
}

export function getPalette(
  selectionId: string,
  customThemes: Record<string, CustomThemeEntry> = {},
  prefersLight?: boolean,
): ThemePalette {
  const resolved = resolvePresetId(selectionId, customThemes, prefersLight);
  if (Object.hasOwn(PRESETS, resolved)) {
    return { ...PRESETS[resolved as BuiltinPresetId] };
  }
  if (Object.hasOwn(customThemes, resolved) && customThemes[resolved]?.tokens) {
    return { ...customThemes[resolved].tokens };
  }
  return { ...PRESETS.pager_dark };
}

export function exportThemeJson(name: string, tokens: ThemePalette): string {
  const check = validateCustomTheme({ name, tokens });
  if (!check.ok) {
    throw new Error(`Invalid theme: ${check.error}`);
  }
  return JSON.stringify({ name: check.name, tokens: check.tokens }, null, 2);
}

export function parseCustomThemeJson(rawJson: unknown): ThemeValidationResult {
  if (typeof rawJson !== "string") {
    return { ok: false, error: "invalid_json_type" };
  }
  const bytes = new TextEncoder().encode(rawJson).byteLength;
  if (bytes === 0 || bytes > MAX_THEME_FILE_BYTES) {
    return { ok: false, error: "invalid_file_size" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson, (key, value) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error("forbidden_key");
      }
      return value;
    });
  } catch (err) {
    if (err instanceof Error && err.message === "forbidden_key") {
      return { ok: false, error: "forbidden_key" };
    }
    return { ok: false, error: "invalid_json_syntax" };
  }
  return validateCustomTheme(parsed);
}

export function isLightPalette(palette: ThemePalette): boolean {
  return relativeLuminance(palette.bg_base) > 0.45;
}

export function applyThemeToDocument(
  selectionId: string,
  options: {
    customThemes?: Record<string, CustomThemeEntry>;
    uiScale?: number;
    prefersLight?: boolean;
    root?: {
      style?: { setProperty: (name: string, value: string) => void };
      setAttribute?: (name: string, value: string) => void;
    } | null;
  } = {},
): ThemePalette {
  const customThemes = options.customThemes ?? {};
  const resolved = resolvePresetId(selectionId, customThemes, options.prefersLight);
  const palette = getPalette(resolved, customThemes, options.prefersLight);
  const root = options.root ?? globalThis.document?.documentElement;
  if (!root || !root.style) return palette;
  for (const tok of REQUIRED_TOKENS) {
    root.style.setProperty(tokenToCssVar(tok), palette[tok]);
  }
  const clampedScale = clampUiScale(options.uiScale ?? DEFAULT_UI_SCALE);
  root.style.setProperty("--cf-ui-scale", String(clampedScale));
  root.style.setProperty("--cf-color-scheme", isLightPalette(palette) ? "light" : "dark");
  root.setAttribute?.("data-theme", resolved);
  root.setAttribute?.("data-theme-mode", isLightPalette(palette) ? "light" : "dark");
  return palette;
}

export function watchSystemTheme(onChange: (prefersLight: boolean) => void): () => void {
  const mq = globalThis.window?.matchMedia?.("(prefers-color-scheme: light)");
  if (!mq) return () => {};
  const handler = (e: MediaQueryListEvent) => onChange(e.matches);
  mq.addEventListener?.("change", handler);
  return () => mq.removeEventListener?.("change", handler);
}

export interface StoredThemeState {
  preset: string;
  uiScale: number;
  customThemes: Record<string, CustomThemeEntry>;
}

export function loadThemeState(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): StoredThemeState {
  let preset: string = DEFAULT_PRESET;
  let uiScale = DEFAULT_UI_SCALE;
  const customThemes: Record<string, CustomThemeEntry> = {};
  if (!storage) return { preset, uiScale, customThemes };
  try {
    const rawCustom = storage.getItem(STORAGE_KEY_CUSTOM);
    if (rawCustom) {
      const parsed = JSON.parse(rawCustom) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
          if (!id.startsWith(CUSTOM_PREFIX) || FORBIDDEN_KEYS.has(id)) continue;
          const res = validateCustomTheme(entry);
          if (res.ok) {
            customThemes[id] = { id, slug: res.slug, name: res.name, tokens: res.tokens };
          }
        }
      }
    }
    const savedPreset = storage.getItem(STORAGE_KEY_PRESET);
    if (
      savedPreset &&
      (savedPreset === SYSTEM_PRESET ||
        Object.hasOwn(PRESETS, savedPreset) ||
        Object.hasOwn(customThemes, savedPreset))
    ) {
      preset = savedPreset;
    }
    const rawScale = storage.getItem(STORAGE_KEY_SCALE);
    const savedScale = rawScale === null ? Number.NaN : Number(rawScale);
    if (Number.isFinite(savedScale)) {
      const hasV2 = storage.getItem(STORAGE_KEY_SCALE_V2) === "1";
      uiScale =
        !hasV2 && Math.abs(savedScale - 1.0) < 0.001
          ? DEFAULT_UI_SCALE
          : clampUiScale(savedScale);
    }
  } catch {
    // Ignore storage read errors in restricted contexts.
  }
  return { preset, uiScale, customThemes };
}

export const THEME_SYNC_CHANNEL = "campfire-desktop-theme-sync-v1";

export function broadcastThemeSync(state: {
  preset: string;
  uiScale: number;
  customThemes: Record<string, CustomThemeEntry>;
}): void {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const bc = new BroadcastChannel(THEME_SYNC_CHANNEL);
    bc.postMessage({
      type: "theme_update",
      preset: state.preset,
      uiScale: clampUiScale(state.uiScale),
      customThemes: state.customThemes,
    });
    bc.close();
  } catch {
    // Ignore BroadcastChannel unavailability.
  }
}

export function clearLegacyThemeLocalStorage(
  storage: Pick<Storage, "removeItem"> | undefined = globalThis.localStorage,
): void {
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY_PRESET);
    storage.removeItem(STORAGE_KEY_SCALE);
    storage.removeItem(STORAGE_KEY_SCALE_V2);
    storage.removeItem(STORAGE_KEY_CUSTOM);
  } catch {
    // Ignore storage failures.
  }
}

export function saveThemeState(
  state: StoredThemeState,
  storage?: Pick<Storage, "setItem">,
): void {
  // Themes persist strictly in encrypted DesktopPreferences (never default to plaintext localStorage).
  // Broadcast live theme tokens to any open pop-out windows.
  broadcastThemeSync(state);
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY_PRESET, state.preset);
    storage.setItem(STORAGE_KEY_SCALE, String(clampUiScale(state.uiScale)));
    storage.setItem(STORAGE_KEY_SCALE_V2, "1");
    const serializable: Record<string, { name: string; tokens: ThemePalette }> = {};
    for (const [id, entry] of Object.entries(state.customThemes || {})) {
      if (id.startsWith(CUSTOM_PREFIX) && !FORBIDDEN_KEYS.has(id) && entry?.name && entry?.tokens) {
        serializable[id] = { name: entry.name, tokens: entry.tokens };
      }
    }
    storage.setItem(STORAGE_KEY_CUSTOM, JSON.stringify(serializable));
  } catch {
    // Ignore storage errors.
  }
}
