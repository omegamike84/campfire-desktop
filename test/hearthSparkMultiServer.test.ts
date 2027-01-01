import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { resolveSparkActionTarget } from "../src/components/sidebarHelpers.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(__dirname, "..");

test("resolveSparkActionTarget allows extinguishing even when viewing another server, a DM, null, or empty channels", () => {
  const spark = { channel_id: "ch-fc-general" };

  assert.deepEqual(
    resolveSparkActionTarget("fc", [], { accountKey: "ne", channelId: "ch-ne-general", kind: "channel" }, spark),
    { active: true, channelId: "ch-fc-general" },
  );
  assert.deepEqual(
    resolveSparkActionTarget("fc", [], { accountKey: "fc", channelId: "dm-1", kind: "dm" }, spark),
    { active: true, channelId: "ch-fc-general" },
  );
  assert.deepEqual(
    resolveSparkActionTarget("fc", [], null, spark),
    { active: true, channelId: "ch-fc-general" },
  );
  assert.deepEqual(
    resolveSparkActionTarget("fc", [], null, { channel_id: null }),
    { active: true, channelId: "" },
  );
});

test("resolveSparkActionTarget uses active non-archived channel on the same server", () => {
  const channels = [
    { id: "ch-text-1", type: "text", is_archived: false },
    { id: "ch-camp-1", type: "campfire", is_archived: false },
  ];

  assert.deepEqual(
    resolveSparkActionTarget("fc", channels, { accountKey: "fc", channelId: "ch-camp-1", kind: "channel" }, null),
    { active: false, channelId: "ch-camp-1" },
  );
});

test("resolveSparkActionTarget falls back in text -> campfire -> voice/video order and skips DM/archived channels", () => {
  const withText = [
    { id: "dm-1", type: "dm", is_archived: false },
    { id: "arch-text", type: "text", is_archived: true },
    { id: "vid-1", type: "video", is_archived: false },
    { id: "camp-1", type: "campfire", is_archived: false },
    { id: "text-1", type: "text", is_archived: false },
  ];

  // Different server active
  assert.deepEqual(
    resolveSparkActionTarget("fc", withText, { accountKey: "ne", channelId: "ne-1", kind: "channel" }, null),
    { active: false, channelId: "text-1" },
  );
  // DM active on same server
  assert.deepEqual(
    resolveSparkActionTarget("fc", withText, { accountKey: "fc", channelId: "dm-1", kind: "dm" }, null),
    { active: false, channelId: "text-1" },
  );
  // Archived channel active on same server
  assert.deepEqual(
    resolveSparkActionTarget("fc", withText, { accountKey: "fc", channelId: "arch-text", kind: "channel" }, null),
    { active: false, channelId: "text-1" },
  );
  // Null activeConversation
  assert.deepEqual(
    resolveSparkActionTarget("fc", withText, null, null),
    { active: false, channelId: "text-1" },
  );

  // Fallback to campfire when no eligible text channel exists
  const noText = [
    { id: "vid-1", type: "video", is_archived: false },
    { id: "camp-1", type: "campfire", is_archived: false },
  ];
  assert.deepEqual(
    resolveSparkActionTarget("fc", noText, null, null),
    { active: false, channelId: "camp-1" },
  );

  // Fallback to video/voice when only media channels exist
  const onlyVoice = [{ id: "voice-1", type: "voice", is_archived: false }];
  assert.deepEqual(
    resolveSparkActionTarget("fc", onlyVoice, null, null),
    { active: false, channelId: "voice-1" },
  );
});

test("resolveSparkActionTarget returns null when no spark is lit and no eligible channel exists", () => {
  const ineligible = [
    { id: "dm-1", type: "dm", is_archived: false },
    { id: "arch-1", type: "text", is_archived: true },
  ];

  assert.equal(resolveSparkActionTarget("fc", [], null, null), null);
  assert.equal(resolveSparkActionTarget("fc", ineligible, null, null), null);
});

test("ChannelSidebar and App multi-server Hearth spark regressions", () => {
  const sidebarSrc = readFileSync(resolve(desktopRoot, "src/components/ChannelSidebar.tsx"), "utf8");
  const appSrc = readFileSync(resolve(desktopRoot, "src/App.tsx"), "utf8");

  assert.match(sidebarSrc, /resolveSparkActionTarget\(/);
  assert.doesNotMatch(sidebarSrc, /\{activeConversation\?\.accountKey === acc\.accountKey && \(/);
  assert.match(appSrc, /hearthStatusByAcc/);
  assert.match(appSrc, /setAccountHearthStatus/);
});
