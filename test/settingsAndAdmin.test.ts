import assert from "node:assert/strict";
import test from "node:test";
import {
  ADMIN_TABS,
  AI_PROVIDER_OPTIONS,
  canAccessAdminTab,
  canModerateTarget,
  canRefreshAiModels,
  formatRoleLabel,
  getAccessibleAdminTabs,
  isOwnerOrAdmin,
  isStaffRole,
  parseRepitchJsonSafe,
  parseSafeJsonObject,
  resolveAiCompanionBanner,
  validateAssetUpload,
  validateQuorumConfig,
} from "../src/components/admin/adminHelpers.ts";
import {
  computeSquareCropRect,
  formatBackupCodesText,
  friendlySettingsError,
  SETTINGS_TABS,
  validateAvatarFile,
  validateRecoveryWords,
  validateThemeDraft,
} from "../src/components/settings/settingsHelpers.ts";
import { PRESETS } from "../src/themes.ts";

test("Admin role gating enforces owner/admin/moderator/member boundaries", () => {
  assert.equal(ADMIN_TABS.length, 11);
  assert.equal(isStaffRole("owner"), true);
  assert.equal(isStaffRole("admin"), true);
  assert.equal(isStaffRole("moderator"), true);
  assert.equal(isStaffRole("member"), false);
  assert.equal(isOwnerOrAdmin("owner"), true);
  assert.equal(isOwnerOrAdmin("admin"), true);
  assert.equal(isOwnerOrAdmin("moderator"), false);

  assert.equal(getAccessibleAdminTabs("owner").length, 11);
  assert.equal(getAccessibleAdminTabs("admin").length, 11);
  const modTabs = getAccessibleAdminTabs("moderator").map((t) => t.id);
  assert.deepEqual(modTabs, ["members", "audit", "channels"]);
  assert.equal(ADMIN_TABS.find((t) => t.id === "invites")?.ownerAdminOnly, true);
  assert.equal(canAccessAdminTab("moderator", "invites"), false);
  assert.equal(canAccessAdminTab("moderator", "quorum"), false);
  assert.equal(canAccessAdminTab("moderator", "federation"), false);
  assert.equal(getAccessibleAdminTabs("member").length, 0);

  assert.equal(canModerateTarget("owner", "admin"), true);
  assert.equal(canModerateTarget("admin", "owner"), false);
  assert.equal(canModerateTarget("admin", "admin"), false);
  assert.equal(canModerateTarget("admin", "moderator"), true);
  assert.equal(canModerateTarget("moderator", "admin"), false);
  assert.equal(canModerateTarget("moderator", "owner"), false);
  assert.equal(canModerateTarget("moderator", "moderator"), false);
  assert.equal(canModerateTarget("moderator", "member"), true);

  assert.equal(formatRoleLabel("moderator"), "Moderator");
  assert.equal(ADMIN_TABS.find((t) => t.id === "audit")?.shortLabel, "Bans & Log");
  assert.equal(ADMIN_TABS.find((t) => t.id === "assets")?.shortLabel, "Worlds & Music");
});

test("Admin asset upload caps match server/SDK limits", () => {
  assert.equal(validateAssetUpload("room", 32 * 1024 * 1024).ok, true);
  assert.equal(validateAssetUpload("room", 32 * 1024 * 1024 + 1).ok, false);
  assert.equal(validateAssetUpload("jukebox", 15 * 1024 * 1024).ok, true);
  assert.equal(validateAssetUpload("jukebox", 15 * 1024 * 1024 + 1).ok, false);
  assert.equal(validateAssetUpload("icon", 512 * 1024).ok, true);
  assert.equal(validateAssetUpload("icon", 512 * 1024 + 1).ok, false);
  assert.equal(validateAssetUpload("icon", 0).ok, false);
});

test("Admin quorum validation and repitch JSON parser reject invalid/poisoned inputs", () => {
  const goodStewards = [
    { label: "Alice", steward_sig_fp: "a".repeat(96), steward_sig_pub: "A".repeat(2648) },
    { label: "Bob", steward_sig_fp: "b".repeat(96), steward_sig_pub: "B".repeat(2648) },
  ];
  assert.equal(validateQuorumConfig(2, goodStewards).ok, true);
  assert.equal(validateQuorumConfig(3, goodStewards).ok, false);
  assert.equal(validateQuorumConfig(0, goodStewards).ok, false);
  assert.equal(
    validateQuorumConfig(1, [{ label: "Bad", steward_sig_fp: "short", steward_sig_pub: "A".repeat(2648) }]).ok,
    false,
  );

  const okParsed = parseRepitchJsonSafe(
    JSON.stringify({ source_server_sig_pub: "A".repeat(2648), entries: [], blobs: {} }),
  );
  assert.equal(okParsed.ok, true);
  const missingKey = parseRepitchJsonSafe(JSON.stringify({ entries: [] }));
  assert.equal(missingKey.ok, false);
  const protoParsed = parseRepitchJsonSafe(
    '{"__proto__":{"polluted":true},"source_server_sig_pub":"A","entries":[]}',
  );
  assert.equal(protoParsed.ok, false);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const oversized = parseRepitchJsonSafe(" ".repeat(25 * 1024 * 1024 + 10));
  assert.equal(oversized.ok, false);

  assert.equal(parseSafeJsonObject('{"ok":true}', 64).ok, true);
  assert.equal(parseSafeJsonObject("[1,2,3]", 64).ok, false);
  assert.equal(parseSafeJsonObject('{"constructor":{}}', 64).ok, false);
  assert.equal(parseSafeJsonObject('{"prototype":{}}', 64).ok, false);
  assert.equal(parseSafeJsonObject('{"a":"' + "x".repeat(80) + '"}', 64).ok, false);
});

test("Settings tabs, avatar validation, square crop, recovery words, backup codes, and theme draft", () => {
  assert.equal(SETTINGS_TABS.length, 8);
  assert.equal(validateAvatarFile({ size: 200 * 1024, type: "image/png" }).ok, true);
  assert.equal(validateAvatarFile({ size: 10 * 1024 * 1024 + 1, type: "image/png" }).ok, false);
  assert.equal(validateAvatarFile({ size: 0, type: "image/png" }).ok, false);
  assert.equal(validateAvatarFile({ size: 1024, type: "image/svg+xml" }).ok, false);

  const rect = computeSquareCropRect(1200, 800, 1, 0, 0);
  assert.equal(rect.sSize, 800);
  assert.equal(rect.sx, 200);
  assert.equal(rect.sy, 0);

  const backupTxt = formatBackupCodesText(["AAAA-1111", "BBBB-2222"]);
  assert.ok(backupTxt.includes("AAAA-1111") && backupTxt.includes("BBBB-2222"));

  assert.equal(validateRecoveryWords("abandon ".repeat(23) + "abandon").ok, true);
  assert.equal(validateRecoveryWords("only three words").ok, false);

  const base = PRESETS.pager_dark;
  assert.equal(validateThemeDraft("My Theme", { ...base }).ok, true);
  assert.equal(validateThemeDraft("", { ...base }).ok, false);
  assert.equal(validateThemeDraft("Bad Color", { ...base, accent: "red" }).ok, false);

  assert.match(friendlySettingsError(new Error("HTTP 401 unauthorized\n    at foo (bar.ts:1:2)")), /password or sign-in session/i);
  assert.match(friendlySettingsError(new Error("mfa_enrollment_required")), /requires two-step sign-in/i);
  assert.equal(friendlySettingsError(new Error("{\"raw\":\"json\"}"), "Clean fallback."), "Clean fallback.");
});

test("AI provider list includes OpenRouter, model refresh gating, and sidecar banner states", () => {
  const kinds = AI_PROVIDER_OPTIONS.map((p) => p.kind);
  assert.ok(kinds.includes("openrouter"));
  assert.ok(kinds.includes("openai_compat"));
  assert.ok(kinds.includes("openai"));
  assert.ok(kinds.includes("anthropic"));
  assert.ok(kinds.includes("gemini"));
  assert.ok(kinds.includes("xai"));
  assert.ok(kinds.includes("ollama"));

  // Providers requiring explicit endpoint
  assert.equal(canRefreshAiModels("openai_compat", "", "sk-123"), false);
  assert.equal(canRefreshAiModels("openai_compat", "https://api.example.com/v1", ""), true);
  assert.equal(canRefreshAiModels("ollama", "", ""), false);
  assert.equal(canRefreshAiModels("ollama", "http://ollama:11434", ""), true);

  // Cloud providers with default endpoints allow API key or custom endpoint
  assert.equal(canRefreshAiModels("openrouter", "", ""), false);
  assert.equal(canRefreshAiModels("openrouter", "", "sk-or-123"), true);
  assert.equal(canRefreshAiModels("openrouter", "https://openrouter.ai/api/v1", ""), true);
  assert.equal(canRefreshAiModels("openai", "", "sk-123"), true);
  assert.equal(canRefreshAiModels("anthropic", "", "sk-ant-123"), true);
  assert.equal(canRefreshAiModels("gemini", "", "AIza-123"), true);
  assert.equal(canRefreshAiModels("xai", "", "xai-123"), true);

  // Companion banner states
  assert.equal(resolveAiCompanionBanner(null, 0).kind, "warning");
  assert.match(resolveAiCompanionBanner(null, 0).message, /could not detect/i);

  const disabled = resolveAiCompanionBanner(
    {
      ai_agents_enabled: false,
      configured_agent_count: 0,
      connected_companion_count: 0,
      companion_detected: false,
    },
    0,
  );
  assert.equal(disabled.kind, "warning");
  assert.match(disabled.message, /disabled/i);

  const noSidecarEmpty = resolveAiCompanionBanner(
    {
      ai_agents_enabled: true,
      configured_agent_count: 0,
      connected_companion_count: 0,
      companion_detected: false,
    },
    0,
  );
  assert.equal(noSidecarEmpty.kind, "warning");
  assert.match(noSidecarEmpty.message, /No AI companion sidecar detected/i);

  const noSidecarConfigured = resolveAiCompanionBanner(
    {
      ai_agents_enabled: true,
      configured_agent_count: 1,
      connected_companion_count: 0,
      companion_detected: false,
    },
    1,
  );
  assert.equal(noSidecarConfigured.kind, "warning");
  assert.match(noSidecarConfigured.message, /Configured assistants will not come online/i);

  const online = resolveAiCompanionBanner(
    {
      ai_agents_enabled: true,
      configured_agent_count: 1,
      connected_companion_count: 1,
      companion_detected: true,
    },
    1,
  );
  assert.equal(online.kind, "success");
  assert.match(online.message, /1 connected/i);
});
