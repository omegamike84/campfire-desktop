/**
 * Pure, unit-testable helpers and RBAC policies for the Server Admin Panel.
 * Zero DOM/Preact dependencies so Node `--test` can import this file directly.
 */

export type AdminTabId =
  | "members"
  | "audit"
  | "invites"
  | "channels"
  | "bots"
  | "policy"
  | "health"
  | "federation"
  | "discovery"
  | "quorum"
  | "assets";

export interface AdminTabMeta {
  id: AdminTabId;
  label: string;
  shortLabel: string;
  ownerAdminOnly: boolean;
  description: string;
}

export const ADMIN_TABS: readonly AdminTabMeta[] = [
  {
    id: "members",
    label: "Members",
    shortLabel: "Members",
    ownerAdminOnly: false,
    description: "Search members, update roles, moderate channels, or issue recovery actions.",
  },
  {
    id: "audit",
    label: "Bans & Audit Log",
    shortLabel: "Bans & Log",
    ownerAdminOnly: false,
    description: "Review active bans, unban accounts, and inspect the server activity log.",
  },
  {
    id: "invites",
    label: "Invites & Accounts",
    shortLabel: "Invites",
    ownerAdminOnly: true,
    description: "Create invite links and pre-provision accounts with one-time claim links.",
  },
  {
    id: "channels",
    label: "Channels",
    shortLabel: "Channels",
    ownerAdminOnly: false,
    description: "Manage channels, encryption scaling mode, member lists, and archive imports.",
  },
  {
    id: "bots",
    label: "Bots & AI",
    shortLabel: "Bots & AI",
    ownerAdminOnly: true,
    description: "Manage bots, bridge badges, access tokens, channel grants, and AI helpers.",
  },
  {
    id: "policy",
    label: "Policy & Emojis",
    shortLabel: "Policy",
    ownerAdminOnly: true,
    description: "Edit server rules, upload limits, icon, and encrypted custom emojis.",
  },
  {
    id: "health",
    label: "Server Health",
    shortLabel: "Health",
    ownerAdminOnly: true,
    description: "Check database, voice/video, live connections, and storage diagnostics.",
  },
  {
    id: "federation",
    label: "Federation",
    shortLabel: "Federation",
    ownerAdminOnly: true,
    description: "Configure connected servers, block/allow rules, outbox retries, and portals.",
  },
  {
    id: "discovery",
    label: "Discovery",
    shortLabel: "Discovery",
    ownerAdminOnly: true,
    description: "Control public listing, peer directory sync, and preview your server card.",
  },
  {
    id: "quorum",
    label: "Stewards & Recovery",
    shortLabel: "Recovery",
    ownerAdminOnly: true,
    description: "Manage steward quorum signing, domain moves, and full community restore.",
  },
  {
    id: "assets",
    label: "Worlds & Music",
    shortLabel: "Worlds & Music",
    ownerAdminOnly: true,
    description: "Upload custom rooms and jukebox audio (3D playback happens in Campfire 3D).",
  },
];

export const MAX_ROOM_UPLOAD_BYTES = 32 * 1024 * 1024; // 32 MiB
export const MAX_JUKEBOX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MiB
export const MAX_SERVER_ICON_UPLOAD_BYTES = 512 * 1024; // 512 KiB
export const SERVER_ICON_RECOMMENDED_BYTES = 256 * 1024; // Server enforces 256 KiB
export const MAX_REPITCH_JSON_BYTES = 25 * 1024 * 1024; // 25 MiB

const MODERATOR_ALLOWED_TABS = new Set<AdminTabId>([
  "members",
  "audit",
  "channels",
]);

const HEX_96_RE = /^[0-9a-f]{96}$/i;
const EMOJI_SHORTCODE_RE = /^[a-z0-9_]{2,32}$/;
const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const ROLE_RANK: Record<string, number> = {
  member: 0,
  moderator: 1,
  admin: 2,
  owner: 3,
};

export function normalizeRole(role: string | null | undefined): string {
  return (role ?? "").trim().toLowerCase();
}

export function getRoleRank(role: string | null | undefined): number {
  return ROLE_RANK[normalizeRole(role)] ?? -1;
}

export function formatRoleLabel(role: string | null | undefined): string {
  const norm = normalizeRole(role);
  if (!norm) return "Member";
  return norm.charAt(0).toUpperCase() + norm.slice(1);
}

export function canModerateTarget(
  actorRole: string | null | undefined,
  targetRole: string | null | undefined,
): boolean {
  if (isOwnerRole(actorRole)) return true;
  return getRoleRank(actorRole) > getRoleRank(targetRole);
}

export function isOwnerOrAdmin(role: string | null | undefined): boolean {
  const norm = normalizeRole(role);
  return norm === "owner" || norm === "admin";
}

export function isOwnerRole(role: string | null | undefined): boolean {
  return normalizeRole(role) === "owner";
}

export function isStaffRole(role: string | null | undefined): boolean {
  const norm = normalizeRole(role);
  return norm === "owner" || norm === "admin" || norm === "moderator";
}

export function canAccessAdminTab(role: string | null | undefined, tabId: AdminTabId): boolean {
  if (isOwnerOrAdmin(role)) return true;
  if (normalizeRole(role) === "moderator") {
    return MODERATOR_ALLOWED_TABS.has(tabId);
  }
  return false;
}

export function getAccessibleAdminTabs(role: string | null | undefined): AdminTabMeta[] {
  return ADMIN_TABS.filter((tab) => canAccessAdminTab(role, tab.id));
}

export interface QuorumStewardDraft {
  label: string;
  steward_sig_fp: string;
  steward_sig_pub: string;
}

export interface QuorumValidationResult {
  ok: boolean;
  error?: string;
}

export function validateQuorumConfig(
  threshold: number,
  stewards: ReadonlyArray<QuorumStewardDraft>,
): QuorumValidationResult {
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 16) {
    return { ok: false, error: "Approval threshold must be a whole number between 1 and 16." };
  }
  if (!Array.isArray(stewards) || stewards.length < 1) {
    return { ok: false, error: "Add at least one steward before saving." };
  }
  if (stewards.length > 16) {
    return { ok: false, error: "A community can have at most 16 stewards." };
  }
  if (threshold > stewards.length) {
    return {
      ok: false,
      error: `Approval threshold (${threshold}) cannot exceed the number of stewards (${stewards.length}).`,
    };
  }
  const seen = new Set<string>();
  for (let i = 0; i < stewards.length; i++) {
    const s = stewards[i];
    const fp = (s?.steward_sig_fp ?? "").trim().toLowerCase();
    const pub = (s?.steward_sig_pub ?? "").trim();
    if (!HEX_96_RE.test(fp)) {
      return {
        ok: false,
        error: `Steward #${i + 1} needs a 96-character hex fingerprint.`,
      };
    }
    if (seen.has(fp)) {
      return {
        ok: false,
        error: `Steward #${i + 1} duplicates an existing fingerprint.`,
      };
    }
    seen.add(fp);
    if (!pub) {
      return {
        ok: false,
        error: `Steward #${i + 1} is missing its public signing key.`,
      };
    }
  }
  return { ok: true };
}

export type AssetUploadKind = "room" | "jukebox" | "icon";

export interface AssetUploadValidationResult {
  ok: boolean;
  maxBytes: number;
  error?: string;
}

export function validateAssetUpload(
  kind: AssetUploadKind,
  sizeBytes: number,
): AssetUploadValidationResult {
  const maxBytes =
    kind === "room"
      ? MAX_ROOM_UPLOAD_BYTES
      : kind === "jukebox"
        ? MAX_JUKEBOX_UPLOAD_BYTES
        : MAX_SERVER_ICON_UPLOAD_BYTES;
  const label =
    kind === "room"
      ? "Custom world file"
      : kind === "jukebox"
        ? "Jukebox audio file"
        : "Server icon";
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, maxBytes, error: `${label} is empty.` };
  }
  if (sizeBytes > maxBytes) {
    return {
      ok: false,
      maxBytes,
      error: `${label} is too large (${formatBytes(sizeBytes)}). Maximum allowed is ${formatBytes(maxBytes)}.`,
    };
  }
  return { ok: true, maxBytes };
}

export const MAX_SAFE_JSON_BYTES = 1024 * 1024; // 1 MiB default cap for pasted JSON objects

export interface SafeJsonParseResult {
  ok: boolean;
  value?: Record<string, any>;
  error?: string;
}

export function parseSafeJsonObject(
  text: string,
  maxBytes: number = MAX_SAFE_JSON_BYTES,
  label = "JSON",
): SafeJsonParseResult {
  if (typeof text !== "string" || text.trim().length === 0) {
    return { ok: false, error: `${label} is empty.` };
  }
  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > maxBytes) {
    return {
      ok: false,
      error: `${label} exceeds the ${formatBytes(maxBytes)} safety limit.`,
    };
  }
  let forbiddenFound: string | null = null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text, (key, value) => {
      if (FORBIDDEN_JSON_KEYS.has(key)) {
        forbiddenFound = key;
        return undefined;
      }
      return value;
    });
  } catch {
    return { ok: false, error: `${label} is not valid JSON.` };
  }
  if (forbiddenFound !== null) {
    return { ok: false, error: `${label} contains a disallowed property ("${forbiddenFound}").` };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: `${label} must be a JSON object.` };
  }
  return { ok: true, value: parsed as Record<string, any> };
}

export interface SafeRepitchParseResult {
  ok: boolean;
  bundle?: Record<string, any>;
  error?: string;
}

export function parseRepitchJsonSafe(text: string): SafeRepitchParseResult {
  const res = parseSafeJsonObject(text, MAX_REPITCH_JSON_BYTES, "Snapshot file");
  if (!res.ok || !res.value) {
    return { ok: false, error: res.error };
  }
  const obj = res.value;
  if (typeof obj.source_server_sig_pub !== "string" || !obj.source_server_sig_pub.trim()) {
    return { ok: false, error: 'Snapshot is missing "source_server_sig_pub".' };
  }
  if (!Array.isArray(obj.entries)) {
    return { ok: false, error: 'Snapshot must include an "entries" list.' };
  }
  return { ok: true, bundle: obj };
}

export function normalizeEmojiShortcode(raw: string): string {
  return raw.trim().replace(/^:+|:+$/g, "").toLowerCase();
}

export function isValidEmojiShortcode(raw: string): boolean {
  return EMOJI_SHORTCODE_RE.test(normalizeEmojiShortcode(raw));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KiB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MiB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0s";
  const s = Math.floor(seconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatAdminError(err: unknown): string {
  if (err && typeof err === "object") {
    const anyErr = err as { detail?: unknown; message?: unknown; status?: unknown };
    if (typeof anyErr.detail === "string" && anyErr.detail.trim()) {
      return anyErr.detail.trim();
    }
    if (typeof anyErr.message === "string" && anyErr.message.trim()) {
      return anyErr.message.trim();
    }
  }
  if (typeof err === "string" && err.trim()) return err.trim();
  return "Something went wrong. Please try again.";
}

export const ROOM_PACK_SIG_DOMAIN = "campfire-room-pack-sig-v1|";
export const JUKEBOX_SIG_DOMAIN = "campfire-jukebox-sig-v1|";
export const SCENE_ID_RE = /^[a-z0-9_]{1,64}$/;

export function slugifySceneId(displayName: string): string {
  const base = displayName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return base.length >= 1 ? base : "";
}

export function canonicalJsonCompact(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJsonCompact(v)).join(",")}]`;
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonCompact(rec[k])}`).join(",")}}`;
  }
  throw new TypeError(`Unsupported value in canonical JSON: ${typeof value}`);
}

/**
 * Matches `campfire-server/src/campfire_server/pqc.py:build_room_pack_sig_payload`:
 * `scene_id|source|renderer|scene_sha384|workshop_id|manifest_sha384|wrapped_fek_sha384|nonce_sha384`
 */
export function buildRoomPackSigPayload(params: {
  sceneId: string;
  source: "server_e2ee" | "workshop";
  renderer: "3d" | "2d";
  sceneSha384Hex: string;
  workshopId?: string | null;
  manifestSha384Hex: string;
  wrappedFekSha384Hex?: string | null;
  nonceSha384Hex?: string | null;
}): string {
  const wid = params.workshopId ?? "";
  const fek = params.wrappedFekSha384Hex ?? "";
  const nonce = params.nonceSha384Hex ?? "";
  return [
    params.sceneId,
    params.source,
    params.renderer,
    params.sceneSha384Hex.trim().toLowerCase(),
    wid,
    params.manifestSha384Hex.trim().toLowerCase(),
    fek.trim().toLowerCase(),
    nonce.trim().toLowerCase(),
  ].join("|");
}

/**
 * Matches `campfire-server/src/campfire_server/pqc.py:build_jukebox_sig_payload`:
 * `track_id|channel_id|epoch|duration_ms|blob_sha384|title_ct_sha384|title_nonce_sha384|wrapped_fek_sha384|nonce_sha384`
 */
export function buildJukeboxSigPayload(params: {
  trackId: string;
  channelId?: string | null;
  epoch: number;
  durationMs: number;
  blobSha384Hex: string;
  titleCtSha384Hex: string;
  titleNonceSha384Hex: string;
  wrappedFekSha384Hex: string;
  nonceSha384Hex: string;
}): string {
  return [
    params.trackId,
    params.channelId ?? "",
    String(params.epoch),
    String(params.durationMs),
    params.blobSha384Hex.trim().toLowerCase(),
    params.titleCtSha384Hex.trim().toLowerCase(),
    params.titleNonceSha384Hex.trim().toLowerCase(),
    params.wrappedFekSha384Hex.trim().toLowerCase(),
    params.nonceSha384Hex.trim().toLowerCase(),
  ].join("|");
}

export type FederationPostureId = "isolated" | "peered_cards" | "constellation" | "open";

export interface FederationPostureDef {
  id: FederationPostureId;
  label: string;
  badge?: string;
  description: string;
  settings: {
    federation_enabled: boolean;
    dm_federation_policy: string;
    allow_contact_card_dms: boolean;
    default_federation_discoverability: "leases_only" | "constellation" | "anyone";
  };
}

export const FEDERATION_POSTURES: readonly FederationPostureDef[] = Object.freeze([
  {
    id: "isolated",
    label: "Isolated Hearth",
    description: "Local members only. Disables all cross-server federation, DMs, and lookups.",
    settings: {
      federation_enabled: false,
      dm_federation_policy: "local_only",
      allow_contact_card_dms: false,
      default_federation_discoverability: "leases_only",
    },
  },
  {
    id: "peered_cards",
    label: "Peered + Contact Cards",
    badge: "Recommended",
    description:
      "Connect with explicitly peered servers and allow single-use PQ Contact Cards. Existing mutual friends stay connected even without hubs.",
    settings: {
      federation_enabled: true,
      dm_federation_policy: "peered_only",
      allow_contact_card_dms: true,
      default_federation_discoverability: "leases_only",
    },
  },
  {
    id: "constellation",
    label: "Constellation Vouched",
    description:
      "Accept introductions from peered servers, PQ Contact Cards, and shared Constellation hubs. Existing friendships persist if hubs go offline.",
    settings: {
      federation_enabled: true,
      dm_federation_policy: "constellation",
      allow_contact_card_dms: true,
      default_federation_discoverability: "constellation",
    },
  },
  {
    id: "open",
    label: "Open Federation",
    description:
      "Accept introductions from any verified non-blocked Campfire server, plus peered servers and Contact Cards.",
    settings: {
      federation_enabled: true,
      dm_federation_policy: "open",
      allow_contact_card_dms: true,
      default_federation_discoverability: "anyone",
    },
  },
]);

export function deriveFederationPosture(settings: {
  federation_enabled?: boolean;
  dm_federation_policy?: string;
}): FederationPostureId {
  if (!settings.federation_enabled) return "isolated";
  const policy = String(settings.dm_federation_policy ?? "peered_only").toLowerCase();
  if (policy === "local_only") return "isolated";
  if (policy === "constellation") return "constellation";
  if (policy === "open") return "open";
  return "peered_cards";
}

export function postureToSettingsPatch(posture: FederationPostureId) {
  return (
    FEDERATION_POSTURES.find((p) => p.id === posture)?.settings ?? FEDERATION_POSTURES[1].settings
  );
}

export interface AiProviderOption {
  kind: string;
  label: string;
  endpointPlaceholder: string;
  requiresEndpoint: boolean;
}

export const AI_PROVIDER_OPTIONS: readonly AiProviderOption[] = [
  {
    kind: "openai_compat",
    label: "OpenAI-compatible",
    endpointPlaceholder: "https://api.example.com/v1",
    requiresEndpoint: true,
  },
  {
    kind: "openrouter",
    label: "OpenRouter",
    endpointPlaceholder: "https://openrouter.ai/api/v1 (optional)",
    requiresEndpoint: false,
  },
  {
    kind: "openai",
    label: "OpenAI",
    endpointPlaceholder: "https://api.openai.com/v1 (optional)",
    requiresEndpoint: false,
  },
  {
    kind: "anthropic",
    label: "Anthropic",
    endpointPlaceholder: "https://api.anthropic.com/v1 (optional)",
    requiresEndpoint: false,
  },
  {
    kind: "gemini",
    label: "Gemini",
    endpointPlaceholder: "https://generativelanguage.googleapis.com/v1beta (optional)",
    requiresEndpoint: false,
  },
  {
    kind: "xai",
    label: "xAI",
    endpointPlaceholder: "https://api.x.ai/v1 (optional)",
    requiresEndpoint: false,
  },
  {
    kind: "ollama",
    label: "Ollama (local)",
    endpointPlaceholder: "http://ollama:11434",
    requiresEndpoint: true,
  },
];

export function canRefreshAiModels(
  providerKind: string,
  endpointUrl: string,
  apiKey: string,
): boolean {
  const opt = AI_PROVIDER_OPTIONS.find((p) => p.kind === providerKind);
  if (!opt || opt.requiresEndpoint) {
    return endpointUrl.trim().length > 0;
  }
  return apiKey.trim().length > 0 || endpointUrl.trim().length > 0;
}

export interface AiCompanionStatusSummary {
  ai_agents_enabled: boolean;
  configured_agent_count: number;
  connected_companion_count: number;
  companion_detected: boolean;
}

export function resolveAiCompanionBanner(
  status: AiCompanionStatusSummary | null,
  agentCount: number,
): { kind: "success" | "warning" | "info"; message: string } {
  if (status === null) {
    return {
      kind: "warning",
      message:
        "Could not detect AI companion sidecar status. Assistants require the AI companion sidecar (--profile companion) running with an assistant's bot token to come online and reply.",
    };
  }
  if (!status.ai_agents_enabled) {
    return {
      kind: "warning",
      message:
        "AI assistants are disabled on this server. Enable them in Policy & Emojis, and make sure the AI companion sidecar (docker compose --profile companion) is running so assistants can respond.",
    };
  }
  if (status.companion_detected && status.connected_companion_count > 0) {
    const count = status.connected_companion_count;
    return {
      kind: "success",
      message: `AI companion sidecar detected (${count} connected). Assistants granted to text channels will respond automatically.`,
    };
  }
  if (agentCount === 0) {
    return {
      kind: "warning",
      message:
        "No AI companion sidecar detected yet. Creating an assistant here generates a one-time bot token that must be run with the companion sidecar (docker compose --profile companion) for the assistant to come online and reply.",
    };
  }
  return {
    kind: "warning",
    message:
      "No AI companion sidecar is currently connected. Configured assistants will not come online or reply until the companion sidecar (docker compose --profile companion) is running with an assistant's bot token.",
  };
}
