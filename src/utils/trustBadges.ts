/**
 * Unified Quiet-E2EE trust badge helpers for Campfire Desktop.
 *
 * Design contract:
 * - Normal verified messages show NO badge clutter.
 * - Warnings appear ONLY on failure/unverified, bridge boundary crossing, or archive import.
 * - Contact `✓ Verified` appears cleanly on profile/header when Safety Fingerprint is verified.
 */

import type { SlashCommandItem, TrustDisplayState } from "../types";

export interface TrustBadge {
  kind: "danger" | "warning" | "archived" | "verified";
  label: string;
  title: string;
}

export const BRIDGE_ACTIVE_LABEL = "[Bridge Active — leaves PQ E2EE boundary]";
export const ARCHIVED_LABEL = "[Archived]";
export const VERIFY_FAILED_LABEL = "Signature Unverified";
export const CONTACT_VERIFIED_LABEL = "✓ Verified";

export function getMessageTrustBadges(state: TrustDisplayState): TrustBadge[] {
  const badges: TrustBadge[] = [];
  if (state.verifyFailed || !state.verified) {
    badges.push({
      kind: "danger",
      label: VERIFY_FAILED_LABEL,
      title: "Message signature could not be verified against sender identity keys.",
    });
  }
  if (state.bridgeActive) {
    badges.push({
      kind: "warning",
      label: BRIDGE_ACTIVE_LABEL,
      title: "This message crossed an external bridge and leaves the post-quantum E2EE boundary.",
    });
  }
  if (state.archived) {
    badges.push({
      kind: "archived",
      label: ARCHIVED_LABEL,
      title: "Imported historical archive message re-encrypted on import.",
    });
  }
  return badges;
}

export function getHeaderTrustBadge(options: {
  bridgeActive?: boolean;
  contactVerified?: boolean;
}): TrustBadge | null {
  if (options.bridgeActive) {
    return {
      kind: "warning",
      label: BRIDGE_ACTIVE_LABEL,
      title: "Channel has an active external bridge leaving the post-quantum E2EE boundary.",
    };
  }
  if (options.contactVerified) {
    return {
      kind: "verified",
      label: CONTACT_VERIFIED_LABEL,
      title: "Contact Safety Fingerprint has been verified.",
    };
  }
  return null;
}

export function filterSlashCommands(
  input: string,
  commands: SlashCommandItem[],
  limit = 10,
): SlashCommandItem[] {
  if (!input.startsWith("/")) return [];
  const firstToken = input.slice(1).split(/\s+/)[0].toLowerCase();
  if (/\s/.test(input)) return [];
  return commands
    .filter(
      (cmd) =>
        cmd.name.toLowerCase().startsWith(firstToken) ||
        cmd.description.toLowerCase().includes(firstToken),
    )
    .slice(0, limit);
}
