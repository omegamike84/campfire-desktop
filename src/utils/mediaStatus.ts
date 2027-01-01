import type { MediaState } from "../types";

export type MediaHeaderPillTone = "warning" | "danger" | "neutral";

export interface MediaHeaderStatus {
  showE2eePill: boolean;
  showBlockedPill: boolean;
  connectionPill: {
    label: string;
    tone: MediaHeaderPillTone;
  } | null;
}

export type VoiceDockStatusTone = "ok" | "warning" | "err";

export interface VoiceDockStatus {
  text: string;
  tone: VoiceDockStatusTone;
}

export function formatMediaStatus(status: MediaState["status"]): string {
  switch (status) {
    case "connecting":
      return "Connecting…";
    case "reconnecting":
      return "Reconnecting…";
    case "connected":
      return "Connected";
    case "error":
      return "Call Error";
    default:
      return "Idle";
  }
}

export function getMediaHeaderStatus(
  state: Pick<MediaState, "status" | "e2eeActive" | "e2eeBlockedReason">,
): MediaHeaderStatus {
  const showE2eePill = Boolean(state.e2eeActive);
  const showBlockedPill = !showE2eePill && Boolean(state.e2eeBlockedReason);

  let connectionPill: MediaHeaderStatus["connectionPill"] = null;
  if (state.status === "reconnecting") {
    connectionPill = { label: formatMediaStatus("reconnecting"), tone: "warning" };
  } else if (state.status === "connecting") {
    connectionPill = { label: formatMediaStatus("connecting"), tone: "warning" };
  } else if (state.status === "error" && !state.e2eeBlockedReason) {
    connectionPill = { label: formatMediaStatus("error"), tone: "danger" };
  } else if (state.status === "connected" && !showE2eePill && !showBlockedPill) {
    connectionPill = { label: formatMediaStatus("connected"), tone: "neutral" };
  } else if (state.status === "idle" && !showE2eePill && !showBlockedPill) {
    connectionPill = { label: formatMediaStatus("idle"), tone: "neutral" };
  }

  return {
    showE2eePill,
    showBlockedPill,
    connectionPill,
  };
}

export function getVoiceDockStatus(
  state: Pick<MediaState, "status" | "e2eeActive" | "e2eeBlockedReason">,
): VoiceDockStatus {
  if (state.status === "reconnecting") {
    return { text: "Reconnecting…", tone: "warning" };
  }
  if (state.status === "connecting") {
    return { text: "Connecting…", tone: "warning" };
  }
  if (state.status === "connected" && state.e2eeActive) {
    return { text: "Encrypted Call", tone: "ok" };
  }
  if (state.status === "connected") {
    return { text: "Connected", tone: "ok" };
  }
  if (state.e2eeBlockedReason) {
    return { text: "Encryption Blocked", tone: "err" };
  }
  return { text: "Call Error", tone: "err" };
}
