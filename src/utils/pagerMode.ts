/**
 * Pure, unit-testable helpers for unified Desktop + Pager Mode (Phase 30).
 * Zero DOM/Preact dependencies so Node `--test` can import this directly.
 */

import type {
  CachedMessage,
  DisplayPresence,
  MetaContact,
  PagerDoubleClickAction,
  UiMode,
} from "../types.ts";
import {
  isIncomingFriendStatus,
  type PendingFriendLike,
} from "../components/sidebarHelpers.ts";

export interface PagerFriendInput extends PendingFriendLike {
  presence?: string | null;
}

export interface PagerDmInput {
  dm_id: string;
  channel_id: string;
  is_group: boolean;
  peer_id?: string | null;
  peer_handle?: string | null;
  peer_display_name?: string | null;
  unread_count?: number;
  muted?: boolean;
}

export interface PagerAccountLike {
  accountKey: string;
  payload: {
    server_name: string;
    home_domain: string;
  };
  friends: PagerFriendInput[];
  dms: PagerDmInput[];
}

export interface ConsolidatedPagerBuddy {
  id: string;
  accountKey: string;
  peerUserId: string;
  peerHandle: string;
  displayName: string;
  serverName: string;
  presence: DisplayPresence;
  isFederated: boolean;
  dmChannelId?: string;
  dmId?: string;
  dmMuted?: boolean;
  unreadCount: number;
  metaContactId?: string;
  members?: Array<{
    accountKey: string;
    peerUserId: string;
    peerHandle: string;
    serverName: string;
    presence: DisplayPresence;
  }>;
}

export interface PendingPagerEntry {
  accountKey: string;
  peerUserId: string;
  handle: string;
  serverName: string;
  tier?: string;
}

export interface ConsolidatedPagerRoster {
  pendingIncoming: PendingPagerEntry[];
  filteredIncoming: PendingPagerEntry[];
  pendingOutgoing: PendingPagerEntry[];
  onlineFriends: ConsolidatedPagerBuddy[];
  offlineFriends: ConsolidatedPagerBuddy[];
}

export interface PopoutSyncPayload {
  accountKey: string;
  channelId: string;
  messages: CachedMessage[];
  currentUserId?: string;
  currentUsername?: string;
  canEditMessages?: boolean;
  hasMore?: boolean;
  loadingOlder?: boolean;
  customEmojis?: Array<[string, string]>;
  previewUrls?: Record<string, string>;
}

export const POPOUT_SYNC_SAFE_MAX_BYTES = 850_000;

const PRESENCE_RANK: Record<DisplayPresence, number> = {
  online: 0,
  idle: 1,
  dnd: 2,
  unknown: 3,
  offline: 4,
};

function toDisplayPresence(raw: string | null | undefined, isFederated: boolean): DisplayPresence {
  if (raw === null || raw === undefined) {
    return isFederated ? "unknown" : "offline";
  }
  if (raw === "online" || raw === "idle" || raw === "dnd" || raw === "offline") {
    return raw;
  }
  return isFederated ? "unknown" : "offline";
}

export function normalizeUiMode(raw: unknown): UiMode {
  return raw === "pager" ? "pager" : "desktop";
}

export function normalizePagerDoubleClickAction(raw: unknown): PagerDoubleClickAction {
  return raw === "expand_desktop" ? "expand_desktop" : "pop_out";
}

export function toggleUiMode(current: UiMode): UiMode {
  return current === "pager" ? "desktop" : "pager";
}

export function resolveInitialUiMode(
  urlSearch: string,
  persistedMode?: UiMode | null,
  startupOverride?: { ui_mode?: UiMode; cli_override?: boolean } | null,
): UiMode {
  if (startupOverride?.cli_override && startupOverride.ui_mode) {
    return normalizeUiMode(startupOverride.ui_mode);
  }
  const params = new URLSearchParams(urlSearch.startsWith("?") ? urlSearch : `?${urlSearch}`);
  const fromUrl = params.get("uiMode");
  if (fromUrl === "pager" || fromUrl === "desktop") {
    return fromUrl;
  }
  if (persistedMode === "pager" || persistedMode === "desktop") {
    return persistedMode;
  }
  if (startupOverride?.ui_mode) {
    return normalizeUiMode(startupOverride.ui_mode);
  }
  return "desktop";
}

export function isUiModeToggleShortcut(ev: {
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  key?: string;
}): boolean {
  if (!ev || ev.altKey || !ev.shiftKey) return false;
  if (!ev.ctrlKey && !ev.metaKey) return false;
  return String(ev.key ?? "").toLowerCase() === "p";
}

export function resolvePagerRowOpenBehavior(
  prefAction: PagerDoubleClickAction,
  forcePopout = false,
  forceExpandDesktop = false,
): PagerDoubleClickAction {
  if (forcePopout) return "pop_out";
  if (forceExpandDesktop) return "expand_desktop";
  return normalizePagerDoubleClickAction(prefAction);
}

export function shouldCollapseMediaStageOnModeSwitch(nextMode: UiMode): boolean {
  return nextMode === "pager";
}

export function consolidatePagerBuddies(
  accounts: readonly PagerAccountLike[],
  metaContacts: readonly MetaContact[],
  serverFilter: string | null = null,
): ConsolidatedPagerRoster {
  const visibleAccounts = serverFilter
    ? accounts.filter((a) => a.accountKey === serverFilter)
    : accounts;

  const rawFriends: ConsolidatedPagerBuddy[] = [];
  const pendingIncoming: PendingPagerEntry[] = [];
  const filteredIncoming: PendingPagerEntry[] = [];
  const pendingOutgoing: PendingPagerEntry[] = [];

  for (const acc of visibleAccounts) {
    for (const f of acc.friends) {
      const statusNorm = String(f.status ?? "").trim().toLowerCase();
      if (isIncomingFriendStatus(statusNorm) && f.peer_user_id) {
        const entry: PendingPagerEntry = {
          accountKey: acc.accountKey,
          peerUserId: f.peer_user_id,
          handle: f.peer_handle,
          serverName: acc.payload.server_name,
          tier: f.intro_trust_tier,
        };
        if (f.is_quarantined) {
          filteredIncoming.push(entry);
        } else {
          pendingIncoming.push(entry);
        }
        continue;
      }
      if ((statusNorm === "pending_outgoing" || statusNorm === "pending_out") && f.peer_user_id) {
        pendingOutgoing.push({
          accountKey: acc.accountKey,
          peerUserId: f.peer_user_id,
          handle: f.peer_handle,
          serverName: acc.payload.server_name,
        });
        continue;
      }
      if (statusNorm !== "accepted" && statusNorm !== "friends") continue;
      if (!f.peer_user_id) continue;

      const isFed = Boolean(
        f.peer_domain &&
          acc.payload.home_domain &&
          f.peer_domain.toLowerCase() !== acc.payload.home_domain.toLowerCase(),
      );
      const dm = acc.dms.find((d) => !d.is_group && d.peer_id === f.peer_user_id);
      rawFriends.push({
        id: `${acc.accountKey}::${f.peer_user_id}`,
        accountKey: acc.accountKey,
        peerUserId: f.peer_user_id,
        peerHandle: f.peer_handle,
        displayName: f.display_name || f.peer_handle,
        serverName: acc.payload.server_name,
        presence: toDisplayPresence(f.presence, isFed),
        isFederated: isFed,
        dmChannelId: dm?.channel_id,
        dmId: dm?.dm_id,
        dmMuted: Boolean(dm?.muted),
        unreadCount: dm?.muted ? 0 : (dm?.unread_count ?? 0),
      });
    }
  }

  const consumed = new Set<string>();
  const consolidated: ConsolidatedPagerBuddy[] = [];

  for (const mc of metaContacts) {
    const matches = mc.members
      .map((m) =>
        rawFriends.find((rf) => rf.accountKey === m.accountKey && rf.peerUserId === m.peerUserId),
      )
      .filter((x): x is ConsolidatedPagerBuddy => Boolean(x));
    if (matches.length === 0) continue;
    matches.sort((a, b) => PRESENCE_RANK[a.presence] - PRESENCE_RANK[b.presence]);
    const primary = matches[0];
    for (const m of matches) consumed.add(m.id);
    consolidated.push({
      ...primary,
      id: `meta::${mc.id}`,
      displayName: mc.displayName,
      unreadCount: matches.reduce((sum, m) => sum + m.unreadCount, 0),
      metaContactId: mc.id,
      members: matches.map((m) => ({
        accountKey: m.accountKey,
        peerUserId: m.peerUserId,
        peerHandle: m.peerHandle,
        serverName: m.serverName,
        presence: m.presence,
      })),
    });
  }

  for (const rf of rawFriends) {
    if (!consumed.has(rf.id)) consolidated.push(rf);
  }

  consolidated.sort(
    (a, b) =>
      PRESENCE_RANK[a.presence] - PRESENCE_RANK[b.presence] ||
      a.displayName.localeCompare(b.displayName),
  );

  return {
    pendingIncoming,
    filteredIncoming,
    pendingOutgoing,
    onlineFriends: consolidated.filter((f) => f.presence !== "offline"),
    offlineFriends: consolidated.filter((f) => f.presence === "offline"),
  };
}

function collectAttachmentIds(messages: readonly CachedMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const msg of messages) {
    if (!msg.body_json) continue;
    try {
      const parsed = JSON.parse(msg.body_json) as {
        attachments?: Array<{ attachment_id?: string }>;
      };
      if (Array.isArray(parsed.attachments)) {
        for (const att of parsed.attachments) {
          if (typeof att?.attachment_id === "string" && att.attachment_id) {
            ids.add(att.attachment_id);
          }
        }
      }
    } catch {
      // ignore malformed body_json
    }
  }
  return ids;
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,/i;

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 2;
}

/**
 * Build a scoped chat pop-out sync payload guaranteed to stay safely below
 * Rust's `1 MiB` `MAX_POPOUT_SYNC_BYTES` limit.
 */
export function buildBoundedPopoutSyncPayload(input: {
  accountKey: string;
  channelId: string;
  messages: readonly CachedMessage[];
  currentUserId?: string;
  currentUsername?: string;
  canEditMessages?: boolean;
  hasMore?: boolean;
  loadingOlder?: boolean;
  customEmojis?: ReadonlyMap<string, string> | ReadonlyArray<[string, string]>;
  previewUrls?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  maxBytes?: number;
}): PopoutSyncPayload {
  const maxBytes = input.maxBytes ?? POPOUT_SYNC_SAFE_MAX_BYTES;
  let tail = input.messages.slice(-120);

  const emojiEntries: Array<[string, string]> = [];
  if (input.customEmojis) {
    const iter =
      input.customEmojis instanceof Map
        ? input.customEmojis.entries()
        : Array.isArray(input.customEmojis)
          ? input.customEmojis
          : [];
    for (const [sc, url] of iter) {
      if (typeof sc === "string" && typeof url === "string" && SAFE_DATA_IMAGE_RE.test(url)) {
        emojiEntries.push([sc, url]);
        if (emojiEntries.length >= 64) break;
      }
    }
  }

  const pickPreviews = (msgs: readonly CachedMessage[]): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!input.previewUrls) return out;
    const needed = collectAttachmentIds(msgs);
    if (needed.size === 0) return out;
    if (input.previewUrls instanceof Map) {
      for (const attId of needed) {
        const url = input.previewUrls.get(attId);
        if (url && SAFE_DATA_IMAGE_RE.test(url)) out[attId] = url;
      }
    } else {
      for (const attId of needed) {
        const url = (input.previewUrls as Record<string, string>)[attId];
        if (url && SAFE_DATA_IMAGE_RE.test(url)) out[attId] = url;
      }
    }
    return out;
  };

  let filteredPreviews = pickPreviews(tail);
  let boundedEmojis = emojiEntries;

  const makePayload = (): PopoutSyncPayload => ({
    accountKey: input.accountKey,
    channelId: input.channelId,
    messages: tail,
    currentUserId: input.currentUserId,
    currentUsername: input.currentUsername,
    canEditMessages: input.canEditMessages,
    hasMore: input.hasMore,
    loadingOlder: input.loadingOlder,
    customEmojis: boundedEmojis,
    previewUrls: filteredPreviews,
  });

  let payload = makePayload();
  if (utf8ByteLength(JSON.stringify(payload)) <= maxBytes) return payload;

  // Drop custom emoji payloads first to preserve message history and previews.
  boundedEmojis = [];
  payload = makePayload();
  if (utf8ByteLength(JSON.stringify(payload)) <= maxBytes) return payload;

  // Progressively trim image previews if still oversized.
  const previewKeys = Object.keys(filteredPreviews);
  while (previewKeys.length > 0 && utf8ByteLength(JSON.stringify(payload)) > maxBytes) {
    const dropKey = previewKeys.shift()!;
    delete filteredPreviews[dropKey];
    payload = makePayload();
  }
  if (utf8ByteLength(JSON.stringify(payload)) <= maxBytes) return payload;

  // Finally trim oldest messages in the tail while keeping the most recent context.
  while (tail.length > 1 && utf8ByteLength(JSON.stringify(payload)) > maxBytes) {
    tail = tail.slice(Math.max(1, Math.floor(tail.length / 4)));
    filteredPreviews = pickPreviews(tail);
    payload = makePayload();
  }
  return payload;
}
