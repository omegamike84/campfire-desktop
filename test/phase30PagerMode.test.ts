import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  POPOUT_SYNC_SAFE_MAX_BYTES,
  buildBoundedPopoutSyncPayload,
  consolidatePagerBuddies,
  isUiModeToggleShortcut,
  normalizePagerDoubleClickAction,
  normalizeUiMode,
  resolveInitialUiMode,
  resolvePagerRowOpenBehavior,
  shouldCollapseMediaStageOnModeSwitch,
  toggleUiMode,
} from "../src/utils/pagerMode.ts";
import type { CachedMessage } from "../src/types.ts";

function makeMsg(id: string, body: string, attachments?: Array<{ attachment_id: string }>): CachedMessage {
  return {
    account_key: "acc1",
    channel_id: "ch1",
    message_id: id,
    author_id: "u1",
    author_name: "Alice",
    epoch: 1,
    created_at: "2026-12-31T12:00:00Z",
    edited_at: null,
    reply_to_id: null,
    message_type: "default",
    body_json: JSON.stringify({ body, ...(attachments ? { attachments } : {}) }),
    search_text: body,
    verified: true,
  };
}

test("Phase 30: startup UI mode resolves CLI override, URL query, and persisted preference", () => {
  assert.equal(normalizeUiMode("pager"), "pager");
  assert.equal(normalizeUiMode("anything_else"), "desktop");
  assert.equal(normalizePagerDoubleClickAction("expand_desktop"), "expand_desktop");
  assert.equal(normalizePagerDoubleClickAction("bogus"), "pop_out");
  assert.equal(toggleUiMode("desktop"), "pager");
  assert.equal(toggleUiMode("pager"), "desktop");

  assert.equal(resolveInitialUiMode("", "desktop", { ui_mode: "pager", cli_override: true }), "pager");
  assert.equal(resolveInitialUiMode("?uiMode=pager", "desktop", null), "pager");
  assert.equal(resolveInitialUiMode("", "pager", { ui_mode: "desktop", cli_override: false }), "pager");
  assert.equal(resolveInitialUiMode("", null, { ui_mode: "desktop", cli_override: false }), "desktop");
});

test("Phase 30: Ctrl/Cmd+Shift+P shortcut matches cleanly without hijacking plain Ctrl+P", () => {
  assert.equal(isUiModeToggleShortcut({ ctrlKey: true, shiftKey: true, key: "P" }), true);
  assert.equal(isUiModeToggleShortcut({ metaKey: true, shiftKey: true, key: "p" }), true);
  assert.equal(isUiModeToggleShortcut({ ctrlKey: true, shiftKey: false, key: "p" }), false);
  assert.equal(isUiModeToggleShortcut({ ctrlKey: true, shiftKey: true, altKey: true, key: "p" }), false);
  assert.equal(isUiModeToggleShortcut({ ctrlKey: true, shiftKey: true, key: "k" }), false);
});

test("Phase 30: row open behavior & MediaStage collapse policy preserve live sessions", () => {
  assert.equal(resolvePagerRowOpenBehavior("pop_out"), "pop_out");
  assert.equal(resolvePagerRowOpenBehavior("expand_desktop"), "expand_desktop");
  assert.equal(resolvePagerRowOpenBehavior("expand_desktop", true, false), "pop_out");
  assert.equal(resolvePagerRowOpenBehavior("pop_out", false, true), "expand_desktop");
  assert.equal(shouldCollapseMediaStageOnModeSwitch("pager"), true);
  assert.equal(shouldCollapseMediaStageOnModeSwitch("desktop"), false);
});

test("Phase 30: consolidatePagerBuddies merges MetaContacts, filters servers, and quarantines cold requests", () => {
  const accounts = [
    {
      accountKey: "accA",
      payload: { server_name: "Home", home_domain: "home.example" },
      friends: [
        {
          id: "f1",
          peer_user_id: "u_alice_a",
          peer_handle: "alice@home.example",
          peer_domain: "home.example",
          status: "accepted",
          display_name: "Alice A",
          presence: "offline",
        },
        {
          id: "f_in",
          peer_user_id: "u_bob",
          peer_handle: "bob@home.example",
          peer_domain: "home.example",
          status: "pending_in",
          is_quarantined: false,
        },
        {
          id: "f_q",
          peer_user_id: "u_spam",
          peer_handle: "spam@evil.example",
          peer_domain: "evil.example",
          status: "pending_in",
          is_quarantined: true,
          intro_trust_tier: "constellation",
        },
        {
          id: "f_fed",
          peer_user_id: "u_fed",
          peer_handle: "carol@other.example",
          peer_domain: "other.example",
          status: "accepted",
          display_name: "Carol",
          presence: null,
        },
      ],
      dms: [
        { dm_id: "d1", channel_id: "c_alice_a", is_group: false, peer_id: "u_alice_a", unread_count: 2 },
        { dm_id: "d2", channel_id: "c_fed", is_group: false, peer_id: "u_fed", unread_count: 5, muted: true },
      ],
    },
    {
      accountKey: "accB",
      payload: { server_name: "Guild", home_domain: "guild.example" },
      friends: [
        {
          id: "f2",
          peer_user_id: "u_alice_b",
          peer_handle: "alice@guild.example",
          peer_domain: "guild.example",
          status: "accepted",
          display_name: "Alice B",
          presence: "online",
        },
        {
          id: "f_out",
          peer_user_id: "u_dave",
          peer_handle: "dave@guild.example",
          peer_domain: "guild.example",
          status: "pending_outgoing",
        },
      ],
      dms: [
        { dm_id: "d3", channel_id: "c_alice_b", is_group: false, peer_id: "u_alice_b", unread_count: 3 },
      ],
    },
  ];
  const metas = [
    {
      id: "mc1",
      displayName: "Alice (Merged)",
      members: [
        { accountKey: "accA", peerUserId: "u_alice_a", handle: "alice@home.example" },
        { accountKey: "accB", peerUserId: "u_alice_b", handle: "alice@guild.example" },
      ],
    },
  ];

  const all = consolidatePagerBuddies(accounts, metas, null);
  assert.equal(all.pendingIncoming.length, 1);
  assert.equal(all.pendingIncoming[0].handle, "bob@home.example");
  assert.equal(all.filteredIncoming.length, 1);
  assert.equal(all.filteredIncoming[0].handle, "spam@evil.example");
  assert.equal(all.filteredIncoming[0].tier, "constellation");
  assert.equal(all.pendingOutgoing.length, 1);
  assert.equal(all.pendingOutgoing[0].handle, "dave@guild.example");

  // Merged Alice promotes online status from accB and sums unread (2 + 3 = 5).
  assert.equal(all.onlineFriends.length, 2);
  assert.equal(all.onlineFriends[0].displayName, "Alice (Merged)");
  assert.equal(all.onlineFriends[0].presence, "online");
  assert.equal(all.onlineFriends[0].unreadCount, 5);
  assert.equal(all.onlineFriends[0].members?.length, 2);

  // Federated friend with null presence renders as unknown (not offline), muted DM unread = 0.
  assert.equal(all.onlineFriends[1].displayName, "Carol");
  assert.equal(all.onlineFriends[1].presence, "unknown");
  assert.equal(all.onlineFriends[1].unreadCount, 0);
  assert.equal(all.offlineFriends.length, 0);

  // Server filter scopes strictly to accA.
  const onlyA = consolidatePagerBuddies(accounts, metas, "accA");
  assert.equal(onlyA.pendingOutgoing.length, 0);
  assert.equal(onlyA.offlineFriends.length, 1);
  assert.equal(onlyA.offlineFriends[0].displayName, "Alice (Merged)");
});

test("Phase 30: buildBoundedPopoutSyncPayload filters previews, drops unsafe URIs, and enforces byte cap", () => {
  const safeImg = "data:image/png;base64," + "A".repeat(200);
  const bigImg = "data:image/jpeg;base64," + "B".repeat(300_000);
  const messages = [
    makeMsg("m1", "hi", [{ attachment_id: "att1" }]),
    makeMsg("m2", "big", [{ attachment_id: "att_big" }]),
    makeMsg("m3", "bad", [{ attachment_id: "att_bad" }]),
  ];
  const previews = new Map<string, string>([
    ["att1", safeImg],
    ["att_unused", safeImg],
    ["att_bad", "https://evil.example/tracker.png"],
    ["att_big", bigImg],
  ]);
  const emojis = new Map<string, string>([
    ["party", safeImg],
    ["evil", "javascript:alert(1)"],
  ]);

  const small = buildBoundedPopoutSyncPayload({
    accountKey: "acc1",
    channelId: "ch1",
    messages,
    currentUserId: "u1",
    currentUsername: "alice",
    canEditMessages: true,
    hasMore: true,
    customEmojis: emojis,
    previewUrls: previews,
  });
  assert.equal(small.customEmojis?.length, 1);
  assert.equal(small.customEmojis?.[0][0], "party");
  assert.ok(small.previewUrls?.att1);
  assert.equal(small.previewUrls?.att_unused, undefined);
  assert.equal(small.previewUrls?.att_bad, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(small), "utf8") <= POPOUT_SYNC_SAFE_MAX_BYTES);

  // Tiny cap forces progressive trimming while staying under budget.
  const tight = buildBoundedPopoutSyncPayload({
    accountKey: "acc1",
    channelId: "ch1",
    messages: Array.from({ length: 20 }, (_, i) => makeMsg(`m${i}`, "x".repeat(400), [{ attachment_id: `a${i}` }])),
    customEmojis: new Map([["huge", "data:image/png;base64," + "Z".repeat(5000)]]),
    previewUrls: new Map(
      Array.from({ length: 20 }, (_, i) => [`a${i}`, "data:image/png;base64," + "P".repeat(2000)]),
    ),
    maxBytes: 4000,
  });
  assert.ok(Buffer.byteLength(JSON.stringify(tight), "utf8") <= 4000);
  assert.equal(tight.customEmojis?.length, 0);
});

test("Phase 30: App.tsx keeps session hooks mounted above mode switch and PagerModeView hides avatars on filtered requests", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const appSrc = fs.readFileSync(path.join(root, "src/App.tsx"), "utf8");
  const pagerSrc = fs.readFileSync(path.join(root, "src/components/PagerModeView.tsx"), "utf8");

  const sessionIdx = appSrc.indexOf("useAccountSession(");
  const mediaIdx = appSrc.indexOf("useMediaController(");
  const switchIdx = appSrc.indexOf('uiMode === "pager" ?');
  assert.ok(sessionIdx > 0 && mediaIdx > 0 && switchIdx > 0);
  assert.ok(sessionIdx < switchIdx, "useAccountSession must stay mounted above uiMode switch");
  assert.ok(mediaIdx < switchIdx, "useMediaController must stay mounted above uiMode switch");

  // Confirm Filtered Requests section uses initials only and never reads avatarUrls.
  const fltStart = pagerSrc.indexOf("pager-filtered-group");
  assert.ok(fltStart > 0);
  const fltSlice = pagerSrc.slice(fltStart, fltStart + 1800);
  assert.ok(fltSlice.includes("userInitials(p.handle)"));
  assert.equal(fltSlice.includes("avatarUrls"), false);
  assert.equal(fltSlice.includes("<img"), false);
});
