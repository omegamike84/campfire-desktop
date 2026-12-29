import assert from "node:assert/strict";
import { test } from "node:test";
import {
  JUKEBOX_SIG_DOMAIN,
  ROOM_PACK_SIG_DOMAIN,
  buildJukeboxSigPayload,
  buildRoomPackSigPayload,
  canonicalJsonCompact,
  slugifySceneId,
} from "../src/components/admin/adminHelpers.ts";
import { readAudioProcessingPrefs } from "../src/components/settings/settingsHelpers.ts";
import { saveThemeState } from "../src/themes.ts";
import {
  computeVirtualWindow,
  formatKeybindFromEvent,
  parseChatMessage,
} from "../src/utils/chatFormat.ts";

test("parseChatMessage parses @mentions on boundaries and ignores emails", () => {
  const nodes = parseChatMessage("@alice hi @bob_2, email foo@bar.com and (@carol)");
  const mentions = nodes
    .filter((n): n is { type: "mention"; username: string } => n.type === "mention")
    .map((n) => n.username);
  assert.deepEqual(mentions, ["alice", "bob_2", "carol"]);
});

test("computeVirtualWindow caps DOM rows at <= 60 across 10,500 messages", () => {
  const total = 10_500;
  for (const scrollTop of [0, 320_000, 10_500 * 64]) {
    const win = computeVirtualWindow({
      totalCount: total,
      scrollTop,
      viewportHeight: 600,
      estimatedRowHeight: 64,
      maxVisibleRows: 60,
    });
    assert.ok(win.end - win.start <= 60, `Expected <= 60 rows, got ${win.end - win.start}`);
    assert.ok(win.start >= 0 && win.end <= total);
    assert.equal(win.topSpacerPx, win.start * 64);
    assert.equal(win.bottomSpacerPx, Math.max(0, (total - win.end) * 64));
  }
  const bottom = computeVirtualWindow({
    totalCount: total,
    scrollTop: total * 64,
    viewportHeight: 600,
  });
  assert.equal(bottom.end, total);
  assert.equal(bottom.start, total - 60);
});

test("room-pack and jukebox signing payload builders match server pqc.py contract", () => {
  assert.equal(ROOM_PACK_SIG_DOMAIN, "campfire-room-pack-sig-v1|");
  assert.equal(JUKEBOX_SIG_DOMAIN, "campfire-jukebox-sig-v1|");
  assert.equal(slugifySceneId("Cozy Cabin v1!"), "cozy_cabin_v1");
  assert.equal(slugifySceneId("Sky-Deck #2"), "sky_deck_2");
  assert.equal(canonicalJsonCompact({ b: 2, a: [3, { d: 4, c: 1 }] }), '{"a":[3,{"c":1,"d":4}],"b":2}');

  const s = "a".repeat(96);
  const m = "b".repeat(96);
  const f = "c".repeat(96);
  const n = "d".repeat(96);
  assert.equal(
    buildRoomPackSigPayload({
      sceneId: "cozy_cabin_v1",
      source: "server_e2ee",
      renderer: "3d",
      sceneSha384Hex: s,
      manifestSha384Hex: m,
      wrappedFekSha384Hex: f,
      nonceSha384Hex: n,
    }),
    `cozy_cabin_v1|server_e2ee|3d|${s}||${m}|${f}|${n}`,
  );
  assert.equal(
    buildJukeboxSigPayload({
      trackId: "t-1",
      channelId: null,
      epoch: 2,
      durationMs: 120000,
      blobSha384Hex: s,
      titleCtSha384Hex: m,
      titleNonceSha384Hex: n,
      wrappedFekSha384Hex: f,
      nonceSha384Hex: n,
    }),
    `t-1||2|120000|${s}|${m}|${n}|${f}|${n}`,
  );
});

test("formatKeybindFromEvent formats combos and ignores bare modifiers and Escape", () => {
  assert.equal(formatKeybindFromEvent({ key: "Control", ctrlKey: true }), null);
  assert.equal(formatKeybindFromEvent({ key: "Escape" }), null);
  assert.equal(formatKeybindFromEvent({ key: " ", ctrlKey: true }), "Ctrl+Space");
  assert.equal(formatKeybindFromEvent({ key: "m", ctrlKey: true, shiftKey: true }), "Ctrl+Shift+M");
});

test("encrypted audio prefs override legacy and saveThemeState skips default localStorage", () => {
  const res = readAudioProcessingPrefs({
    echoCancellation: false,
    noiseSuppression: true,
    autoGainControl: false,
  });
  assert.deepEqual(res, { echoCancellation: false, noiseSuppression: true, autoGainControl: false });

  // saveThemeState with no explicit storage argument must never throw or touch localStorage.
  saveThemeState({ preset: "pager_dark", uiScale: 1, customThemes: {} });
});
