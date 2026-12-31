import { invoke } from "@tauri-apps/api/core";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import type { DesktopPreferences } from "../types";

export type NotifyKind = "dm" | "mention" | "channel" | "friend_request" | "call";

export function shouldHideNotificationPreviews(
  prefsHide: boolean,
  lockState: string | boolean,
): boolean {
  return prefsHide || lockState === true || lockState === "locked";
}

export async function maybeNotify(
  prefs: DesktopPreferences,
  kind: NotifyKind,
  title: string,
  body: string,
): Promise<void> {
  if (!prefs.notifications_enabled) return;
  if (prefs.global_presence === "dnd" && kind !== "call") return;
  if (kind === "dm" && !prefs.notify_dm) return;
  if (kind === "mention" && !prefs.notify_mention) return;
  if (kind === "channel" && !prefs.notify_mention) return;
  if (kind === "friend_request" && !prefs.notify_friend_request) return;
  if (kind === "call" && !prefs.notify_call) return;

  try {
    let granted = await isPermissionGranted();
    if (!granted) {
      const perm = await requestPermission();
      granted = perm === "granted";
    }
    if (!granted) return;

    let hidePreviews = prefs.hide_notification_previews;
    if (!hidePreviews) {
      const lockState = await invoke<string | boolean>("is_screen_locked").catch(() => "unknown");
      hidePreviews = shouldHideNotificationPreviews(false, lockState);
    }

    const preview = hidePreviews
      ? kind === "call"
        ? "Incoming call"
        : kind === "friend_request"
          ? "New friend request"
          : "New encrypted message"
      : body.slice(0, 120);

    sendNotification({
      title: hidePreviews ? "Campfire Desktop" : title,
      body: preview,
    });
  } catch {
    // Graceful no-op outside desktop notification daemon
  }
}
