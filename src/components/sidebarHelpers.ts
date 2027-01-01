/**
 * Pure, unit-testable helpers for partitioning incoming friend requests
 * into normal Pending vs muted Filtered Requests (Phase 29 CF-8).
 * Zero DOM/Preact dependencies so Node `--test` can import this directly.
 */

export interface PendingFriendLike {
  id: string;
  peer_user_id: string | null;
  peer_handle: string;
  peer_domain: string;
  status: string;
  display_name?: string | null;
  intro_trust_tier?: string;
  is_quarantined?: boolean;
  issuer_nexus_id?: string | null;
}

export interface AccountWithFriends<F extends PendingFriendLike = PendingFriendLike> {
  accountKey: string;
  friends: F[];
}

export interface PendingPartition<A extends AccountWithFriends<F>, F extends PendingFriendLike> {
  pendingFriends: Array<{ acc: A; f: F }>;
  filteredRequests: Array<{ acc: A; f: F }>;
}

const INCOMING_STATUSES = new Set([
  "pending_in",
  "pending_incoming",
  "pending_received",
  "pending",
]);

export function isIncomingFriendStatus(status: string | null | undefined): boolean {
  return INCOMING_STATUSES.has(String(status ?? "").trim().toLowerCase());
}

export function partitionPendingFriends<A extends AccountWithFriends<F>, F extends PendingFriendLike>(
  accounts: readonly A[],
): PendingPartition<A, F> {
  const pendingFriends: Array<{ acc: A; f: F }> = [];
  const filteredRequests: Array<{ acc: A; f: F }> = [];
  for (const acc of accounts) {
    for (const f of acc.friends) {
      if (!isIncomingFriendStatus(f.status)) continue;
      if (f.is_quarantined) {
        filteredRequests.push({ acc, f });
      } else {
        pendingFriends.push({ acc, f });
      }
    }
  }
  return { pendingFriends, filteredRequests };
}

export function shouldNotifyFriendRequest(payload: Record<string, unknown> | null | undefined): boolean {
  if (!payload || typeof payload !== "object") return true;
  return !Boolean(payload.is_quarantined);
}

export function formatTrustTierLabel(tier: string | null | undefined): string {
  switch (String(tier ?? "").trim().toLowerCase()) {
    case "peered":
      return "Peered";
    case "contact_card":
      return "Contact Card";
    case "constellation":
      return "Constellation";
    case "open":
      return "Open Server";
    case "local":
      return "Local";
    default:
      return "Unpeered";
  }
}

export interface SparkChannelLike {
  id: string;
  type?: string | null;
  is_archived?: boolean | null;
}

export interface SparkConversationLike {
  accountKey: string;
  channelId: string;
  kind: string;
}

export interface SparkActionTarget {
  active: boolean;
  channelId: string;
}

const NON_TEXT_SPARK_CHANNEL_TYPES = new Set(["campfire", "video", "voice"]);

export function resolveSparkActionTarget(
  accountKey: string,
  channels: readonly SparkChannelLike[],
  activeConversation: SparkConversationLike | null,
  mySpark: { channel_id?: string | null } | null | undefined,
): SparkActionTarget | null {
  if (mySpark) {
    return {
      active: true,
      channelId: mySpark.channel_id ?? "",
    };
  }

  const eligible = channels.filter(
    (ch) => String(ch.type ?? "").trim().toLowerCase() !== "dm" && !ch.is_archived,
  );
  if (eligible.length === 0) return null;

  if (
    activeConversation?.accountKey === accountKey &&
    activeConversation.kind === "channel" &&
    eligible.some((ch) => ch.id === activeConversation.channelId)
  ) {
    return {
      active: false,
      channelId: activeConversation.channelId,
    };
  }

  const firstText = eligible.find(
    (ch) => !NON_TEXT_SPARK_CHANNEL_TYPES.has(String(ch.type ?? "").trim().toLowerCase()),
  );
  if (firstText) return { active: false, channelId: firstText.id };

  const firstCampfire = eligible.find(
    (ch) => String(ch.type ?? "").trim().toLowerCase() === "campfire",
  );
  if (firstCampfire) return { active: false, channelId: firstCampfire.id };

  return { active: false, channelId: eligible[0].id };
}
