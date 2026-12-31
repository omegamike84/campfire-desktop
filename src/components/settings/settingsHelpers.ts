import {
  ARGON2_MEMORY_KIB,
  ARGON2_PARALLELISM,
  ARGON2_TIME_COST,
  b64Decode,
  b64Encode,
  normalizeMnemonic,
  utf8Encode,
  type CampfirePortableClient,
  type ReachabilityTier,
} from "@campfire/sdk/browser";
import {
  MAX_THEME_NAME_LEN,
  REQUIRED_TOKENS,
  validateCustomTheme,
  type ThemePalette,
  type ThemeValidationResult,
} from "../../themes.ts";

export type SettingsTabId =
  | "profile"
  | "appearance"
  | "voice"
  | "security"
  | "notifications"
  | "keeper"
  | "activity"
  | "about";

export interface SettingsTabDef {
  id: SettingsTabId;
  label: string;
  description: string;
}

export const SETTINGS_TABS: readonly SettingsTabDef[] = Object.freeze([
  { id: "profile", label: "Profile & Account", description: "Display info, avatar cropper, email, and account deletion" },
  { id: "appearance", label: "Appearance", description: "Theme presets, UI scale, and custom 13-token theme editor" },
  { id: "voice", label: "Voice & Devices", description: "Microphones, speakers, cameras, push-to-talk, and audio processing" },
  { id: "security", label: "Security & Keys", description: "Two-step sign-in, devices, recovery, reachability, and AI memory" },
  { id: "notifications", label: "Notifications", description: "Desktop alerts, retro sounds, tray, startup, and push quiet hours" },
  { id: "keeper", label: "Hearth Keeper", description: "Optional encrypted community backup mirroring" },
  { id: "activity", label: "Game Activity", description: "Opt-in offline Steam game detection and server exclusions" },
  { id: "about", label: "About", description: "Version, licenses, cryptography summary, and memory diagnostics" },
]);

export interface ReachabilityOption {
  value: ReachabilityTier;
  label: string;
  description: string;
}

export const REACHABILITY_OPTIONS: readonly ReachabilityOption[] = Object.freeze([
  {
    value: "friends_only",
    label: "Friends only",
    description:
      "Only accepted friends can DM you. Your PQ keys, profile, and WebFinger stay hidden from unleased servers.",
  },
  {
    value: "peered_servers",
    label: "Friends & trusted servers",
    description:
      "Members of peered servers can reach you and discover your keys. Hidden from unpeered Constellation and open servers.",
  },
  {
    value: "constellation_servers",
    label: "Constellation & trusted servers",
    description:
      "Members of peered servers and shared Constellation hubs can reach you and fetch your keys (bounded by server policy).",
  },
  {
    value: "message_requests",
    label: "Anyone (as message requests)",
    description:
      "New senders land in requests and can discover your keys when your server allows open federation.",
  },
  {
    value: "contact_card_only",
    label: "Contact card link only",
    description:
      "Only people with one of your single- or limited-use contact links can reach you. Keys and WebFinger stay hidden from all other lookups.",
  },
]);

export function deriveDiscoverabilityLabel(tier: ReachabilityTier): string {
  switch (tier) {
    case "message_requests":
      return "Synced key/profile visibility: Anyone (capped by server ceiling)";
    case "constellation_servers":
      return "Synced key/profile visibility: Peered & Constellation servers";
    case "peered_servers":
      return "Synced key/profile visibility: Peered servers & leased friends";
    default:
      return "Synced key/profile visibility: Active leases & Contact Card holders only";
  }
}

export const MAX_AVATAR_BYTES = 512 * 1024; // 512 KiB
export const ALLOWED_AVATAR_MIMES = new Set(["image/png", "image/webp", "image/jpeg"]);
export const MIN_KEEPER_QUOTA_GIB = 1;
export const MAX_KEEPER_QUOTA_GIB = 50;
export const GIB_BYTES = 1_073_741_824;

export interface AvatarValidationResult {
  ok: boolean;
  error?: string;
}

/** Validates an avatar image file before decoding/cropping (size + declared MIME type). */
export function validateAvatarFile(
  file: { size: number; type: string; name?: string },
  maxBytes = MAX_AVATAR_BYTES,
  maxInputBytes = 10 * 1024 * 1024,
): AvatarValidationResult {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, error: "The selected file is empty." };
  }
  if (file.size > maxInputBytes) {
    return { ok: false, error: "Please choose an image smaller than 10 MiB to crop." };
  }
  const mime = (file.type || "").toLowerCase();
  if (mime && !ALLOWED_AVATAR_MIMES.has(mime)) {
    return { ok: false, error: "Only PNG, WebP, or JPEG images are supported." };
  }
  if (maxBytes <= 0) {
    return { ok: false, error: "Invalid avatar size limit." };
  }
  return { ok: true };
}

export interface CropRect {
  sx: number;
  sy: number;
  sSize: number;
}

/**
 * Computes a safe square source rectangle within an image of (width x height)
 * given zoom >= 1 and normalized pan offsets panX, panY in [-1, 1].
 */
export function computeSquareCropRect(
  width: number,
  height: number,
  zoom: number,
  panX: number,
  panY: number,
): CropRect {
  const safeW = Math.max(1, Math.floor(Number.isFinite(width) ? width : 1));
  const safeH = Math.max(1, Math.floor(Number.isFinite(height) ? height : 1));
  const baseSide = Math.min(safeW, safeH);
  const clampedZoom = Math.min(4, Math.max(1, Number.isFinite(zoom) ? zoom : 1));
  const sSize = Math.max(1, Math.min(baseSide, Math.round(baseSide / clampedZoom)));
  const maxOffsetX = Math.max(0, safeW - sSize);
  const maxOffsetY = Math.max(0, safeH - sSize);
  const nx = Math.min(1, Math.max(-1, Number.isFinite(panX) ? panX : 0));
  const ny = Math.min(1, Math.max(-1, Number.isFinite(panY) ? panY : 0));
  const sx = Math.round(((nx + 1) / 2) * maxOffsetX);
  const sy = Math.round(((ny + 1) / 2) * maxOffsetY);
  return { sx, sy, sSize };
}

/** Validates an in-progress custom theme draft using the canonical 13-token validator. */
export function validateThemeDraft(name: string, tokens: Partial<ThemePalette>): ThemeValidationResult {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_THEME_NAME_LEN) {
    return { ok: false, error: "invalid_name_length" };
  }
  const normalized: Record<string, string> = {};
  for (const tok of REQUIRED_TOKENS) {
    normalized[tok] = String(tokens[tok] ?? "").trim().toLowerCase();
  }
  return validateCustomTheme({ name: trimmed, tokens: normalized });
}

export function formatThemeError(code: string): string {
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
    return `Color value for "${tok}" must be a 6-digit hex code (for example, 3457c9 with a leading #).`;
  }
  return "Theme JSON could not be validated.";
}

/** Formats single-use MFA backup codes as plain text suitable for copying or saving. */
export function formatBackupCodesText(
  codes: readonly string[],
  meta?: { username?: string; serverName?: string },
): string {
  const clean = codes.map((c) => c.trim()).filter(Boolean);
  const lines = [
    "Campfire Two-Step Backup Codes",
    "Keep these in a safe place. Each code works only once.",
  ];
  if (meta?.username || meta?.serverName) {
    lines.push(
      `Account: ${meta.username ?? "unknown"}${meta.serverName ? ` (${meta.serverName})` : ""}`,
    );
  }
  lines.push("");
  clean.forEach((code, idx) => {
    lines.push(`${String(idx + 1).padStart(2, " ")}. ${code}`);
  });
  return lines.join("\n");
}

export interface RecoveryWordsCheck {
  ok: boolean;
  normalized: string;
  wordCount: number;
  error?: string;
}

/** Lightweight synchronous check for a 24-word recovery phrase before checksum verification. */
export function validateRecoveryWords(raw: string): RecoveryWordsCheck {
  const normalized = normalizeMnemonic(raw);
  const words = normalized ? normalized.split(" ") : [];
  if (words.length !== 24) {
    return {
      ok: false,
      normalized,
      wordCount: words.length,
      error: `Enter all 24 recovery words (currently ${words.length}).`,
    };
  }
  if (words.some((w) => !/^[a-z]+$/.test(w))) {
    return {
      ok: false,
      normalized,
      wordCount: words.length,
      error: "Recovery words must contain only lowercase letters a–z.",
    };
  }
  return { ok: true, normalized, wordCount: words.length };
}

export function formatMinutesAsTime(minutes: number | null | undefined, fallback = "22:00"): string {
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) return fallback;
  const clamped = ((Math.trunc(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mm = String(clamped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function parseTimeAsMinutes(value: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return hh * 60 + mm;
}

/** Derives the server authentication secret using the account's live login challenge salt and KDF params. */
export async function deriveAuthSecret(
  client: CampfirePortableClient,
  username: string,
  password: string,
): Promise<string> {
  const ch = await client.loginChallenge(username);
  const authSalt = b64Decode(ch.auth_salt);
  const kdf = ch.kdf_params_json ?? {};
  const pwKeys = await client.crypto.derivePasswordKeys(utf8Encode(password), authSalt, {
    memoryKib: Number(kdf.memory_kib ?? ARGON2_MEMORY_KIB),
    timeCost: Number(kdf.time_cost ?? ARGON2_TIME_COST),
    parallelism: Number(kdf.parallelism ?? ARGON2_PARALLELISM),
  });
  try {
    return b64Encode(pwKeys.authSecret);
  } finally {
    await client.crypto.releaseKeyHandle?.(pwKeys.vaultKey);
    pwKeys.authSecret.fill(0);
    pwKeys.vaultKey.fill(0);
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy textarea fallback
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function downloadTextFile(filename: string, contents: string): void {
  const blob = new Blob([contents], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatShortTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString();
}

export const AUDIO_PROCESSING_LEGACY_KEY = "campfire_desktop_audio_processing_v1";

export function readAudioProcessingPrefs(
  encryptedPrefs?: Partial<{
    echoCancellation: boolean;
    noiseSuppression: boolean;
    autoGainControl: boolean;
  }> | null,
): {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
} {
  const fallback = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  if (encryptedPrefs && typeof encryptedPrefs === "object") {
    return {
      echoCancellation: encryptedPrefs.echoCancellation ?? true,
      noiseSuppression: encryptedPrefs.noiseSuppression ?? true,
      autoGainControl: encryptedPrefs.autoGainControl ?? true,
    };
  }
  try {
    const raw = globalThis.localStorage?.getItem(AUDIO_PROCESSING_LEGACY_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<typeof fallback>;
    return {
      echoCancellation: parsed.echoCancellation ?? true,
      noiseSuppression: parsed.noiseSuppression ?? true,
      autoGainControl: parsed.autoGainControl ?? true,
    };
  } catch {
    return fallback;
  }
}

export function clearLegacyAudioProcessingLocalStorage(): void {
  try {
    globalThis.localStorage?.removeItem(AUDIO_PROCESSING_LEGACY_KEY);
  } catch {
    // Ignore storage failures
  }
}

export function saveAudioProcessingPrefs(next: {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
}): void {
  // No longer persisted in plaintext localStorage; caller persists via encrypted DesktopPreferences.
  void next;
}

/**
 * Converts technical errors (stack traces, HTTP payloads, crypto errors)
 * into concise plain-English messages safe for display in Settings.
 */
export function friendlySettingsError(err: unknown, fallback = "Something went wrong. Please try again."): string {
  const raw = (err instanceof Error ? err.message : String(err ?? "")).split("\n")[0]?.trim() ?? "";
  if (!raw) return fallback;
  const lower = raw.toLowerCase();
  if (lower.includes("401") || lower.includes("unauthorized") || lower.includes("invalid password") || lower.includes("wrong password")) {
    return "Your password or sign-in session could not be verified. Please double-check and try again.";
  }
  if (lower.includes("403") || lower.includes("forbidden")) {
    return "You do not have permission to perform this action on this server.";
  }
  if (lower.includes("404") || lower.includes("not found")) {
    return "That item or feature was not found on this server.";
  }
  if (lower.includes("429") || lower.includes("rate limit")) {
    return "Too many attempts right now. Please wait a moment and try again.";
  }
  if (lower.includes("network") || lower.includes("failed to fetch") || lower.includes("econnrefused") || lower.includes("timed out")) {
    return "Could not reach the server. Check your connection and try again.";
  }
  if (lower.includes("mfa_enrollment_required") || lower.includes("mfa is required")) {
    return "This server requires two-step sign-in, so it cannot be turned off.";
  }
  if (lower.includes("totp") || lower.includes("backup code") || lower.includes("invalid code")) {
    return "That verification code was not accepted. Check your authenticator app or backup code.";
  }
  if (lower.includes("base64") || lower.includes("atob") || lower.includes("invalid character")) {
    return "That value is not formatted correctly. Copy it directly from your saved recovery kit.";
  }
  if (lower.includes("decrypt") || lower.includes("unwrap") || lower.includes("authentication tag") || lower.includes("aead")) {
    return "Could not unlock your saved key backup. Check your 24-word phrase and Recovery Salt.";
  }
  // Hide raw stack frames or overly verbose JSON/internal error dumps
  if (raw.length > 180 || raw.startsWith("{") || /\bat\s+\S+\s*\(/.test(raw)) {
    return fallback;
  }
  return raw;
}
