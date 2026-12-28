import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "preact/hooks";
import type { PushSubscription } from "@campfire/sdk/browser";
import type { AccountRuntimeState } from "../../services/accountManager";
import { playCue } from "../../services/sounds";
import type { DesktopPreferences } from "../../types";
import { formatShortTimestamp, friendlySettingsError } from "./settingsHelpers";

interface NotificationsTabProps {
  prefs: DesktopPreferences;
  accounts: AccountRuntimeState[];
  selectedAccountKey: string;
  onSelectAccountKey: (key: string) => void;
  onUpdatePrefs: (patch: Partial<DesktopPreferences>) => void;
  onShowToast?: (message: string, kind?: "info" | "success" | "warning" | "danger") => void;
}

export function NotificationsTab({
  prefs,
  accounts,
  selectedAccountKey,
  onSelectAccountKey,
  onUpdatePrefs,
  onShowToast,
}: NotificationsTabProps) {
  const account = accounts.find((a) => a.accountKey === selectedAccountKey) ?? accounts[0] ?? null;

  const [autostartEnabled, setAutostartEnabled] = useState<boolean>(prefs.launch_at_startup);
  const [autostartSupported, setAutostartSupported] = useState(true);

  const [pushEnabled, setPushEnabled] = useState(true);
  const [sparksEnabled, setSparksEnabled] = useState(true);
  const [litEnabled, setLitEnabled] = useState(true);
  const [quietStart, setQuietStart] = useState("22:00");
  const [quietEnd, setQuietEnd] = useState("08:00");
  const [quietEnabled, setQuietEnabled] = useState(false);
  const [pushSubs, setPushSubs] = useState<PushSubscription[]>([]);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState<{ kind: "success" | "danger"; text: string } | null>(null);
  const [confirmSubId, setConfirmSubId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void invoke<boolean>("autostart_is_enabled")
      .then((enabled) => {
        if (!cancelled) {
          setAutostartEnabled(enabled);
          setAutostartSupported(true);
        }
      })
      .catch(() => {
        if (!cancelled) setAutostartSupported(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setPushMsg(null);
    setConfirmSubId(null);
    if (!account) {
      setPushSubs([]);
      return;
    }
    let cancelled = false;
    setPushBusy(true);
    void Promise.allSettled([
      account.client.getNotificationPreferences(),
      account.client.listPushSubscriptions(),
    ])
      .then(([prefRes, subRes]) => {
        if (cancelled) return;
        if (prefRes.status === "fulfilled") {
          const p = prefRes.value;
          setPushEnabled(p.push_enabled);
          setSparksEnabled(p.sparks_enabled);
          setLitEnabled(p.campfire_lit_enabled);
          setQuietEnabled(Boolean(p.quiet_hours_enabled));
          if (p.quiet_hours_start) setQuietStart(p.quiet_hours_start.slice(0, 5));
          if (p.quiet_hours_end) setQuietEnd(p.quiet_hours_end.slice(0, 5));
        }
        if (subRes.status === "fulfilled") {
          setPushSubs(subRes.value);
        }
      })
      .finally(() => {
        if (!cancelled) setPushBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [account?.accountKey]);

  const handleToggleAutostart = async (checked: boolean) => {
    setAutostartEnabled(checked);
    onUpdatePrefs({ launch_at_startup: checked });
    try {
      await invoke("autostart_set_enabled", { enabled: checked });
      onShowToast?.(checked ? "Launch at startup enabled." : "Launch at startup disabled.", "success");
    } catch (err) {
      setAutostartEnabled(!checked);
      onUpdatePrefs({ launch_at_startup: !checked });
      onShowToast?.(friendlySettingsError(err, "Could not update launch at startup setting."), "danger");
    }
  };

  const handleSavePushPrefs = async () => {
    if (!account) return;
    setPushBusy(true);
    setPushMsg(null);
    try {
      await account.client.updateNotificationPreferences({
        pushEnabled,
        notifySparks: sparksEnabled,
        notifyCampfireLit: litEnabled,
        quietHoursEnabled: quietEnabled,
        quietHoursStart: quietEnabled ? quietStart : null,
        quietHoursEnd: quietEnabled ? quietEnd : null,
      });
      setPushMsg({ kind: "success", text: "Server push preferences saved." });
      onShowToast?.("Push preferences saved.", "success");
    } catch (err) {
      setPushMsg({
        kind: "danger",
        text: friendlySettingsError(err, "Could not save push preferences."),
      });
    } finally {
      setPushBusy(false);
    }
  };

  const handleDeleteSub = async (subId: string) => {
    if (!account) return;
    try {
      await account.client.deletePushSubscription(subId);
      setPushSubs((prev) => prev.filter((s) => s.subscription_id !== subId));
      setConfirmSubId(null);
      onShowToast?.("Push subscription removed.", "success");
    } catch (err) {
      onShowToast?.(friendlySettingsError(err, "Could not remove push subscription."), "danger");
    }
  };

  return (
    <div className="stack" style={{ gap: "14px" }}>
      <div className="settings-section">
        <span className="settings-section-title">Desktop Alerts</span>
        <div className="stack" style={{ gap: "6px" }}>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={prefs.notifications_enabled}
              onChange={(e) =>
                onUpdatePrefs({ notifications_enabled: (e.target as HTMLInputElement).checked })
              }
            />
            Show desktop notifications
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={prefs.hide_notification_previews}
              onChange={(e) =>
                onUpdatePrefs({ hide_notification_previews: (e.target as HTMLInputElement).checked })
              }
            />
            Hide message previews (privacy mode)
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={!prefs.notifications_enabled}
              checked={prefs.notify_dm}
              onChange={(e) =>
                onUpdatePrefs({ notify_dm: (e.target as HTMLInputElement).checked })
              }
            />
            Direct messages
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={!prefs.notifications_enabled}
              checked={prefs.notify_mention}
              onChange={(e) =>
                onUpdatePrefs({ notify_mention: (e.target as HTMLInputElement).checked })
              }
            />
            Mentions in channels
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={!prefs.notifications_enabled}
              checked={prefs.notify_friend_request}
              onChange={(e) =>
                onUpdatePrefs({ notify_friend_request: (e.target as HTMLInputElement).checked })
              }
            />
            Friend requests
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={!prefs.notifications_enabled}
              checked={prefs.notify_call}
              onChange={(e) =>
                onUpdatePrefs({ notify_call: (e.target as HTMLInputElement).checked })
              }
            />
            Incoming voice &amp; video calls
          </label>
        </div>
      </div>

      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Retro Sound Cues</span>
          <button
            type="button"
            className="btn sm"
            onClick={() => playCue({ ...prefs, sounds_enabled: true }, "message")}
          >
            Test Sound
          </button>
        </div>
        <div className="stack" style={{ gap: "6px" }}>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={prefs.sounds_enabled}
              onChange={(e) =>
                onUpdatePrefs({ sounds_enabled: (e.target as HTMLInputElement).checked })
              }
            />
            Enable retro notification sounds
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={!prefs.sounds_enabled}
              checked={prefs.mute_sounds_when_dnd}
              onChange={(e) =>
                onUpdatePrefs({ mute_sounds_when_dnd: (e.target as HTMLInputElement).checked })
              }
            />
            Mute sounds while set to Do Not Disturb
          </label>
        </div>
        <div className="pill-row">
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={!prefs.sounds_enabled}
              checked={prefs.sound_message}
              onChange={(e) =>
                onUpdatePrefs({ sound_message: (e.target as HTMLInputElement).checked })
              }
            />
            New message
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={!prefs.sounds_enabled}
              checked={prefs.sound_ring}
              onChange={(e) =>
                onUpdatePrefs({ sound_ring: (e.target as HTMLInputElement).checked })
              }
            />
            Incoming call
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={!prefs.sounds_enabled}
              checked={prefs.sound_buddy_online}
              onChange={(e) =>
                onUpdatePrefs({ sound_buddy_online: (e.target as HTMLInputElement).checked })
              }
            />
            Friend online
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={!prefs.sounds_enabled}
              checked={prefs.sound_buddy_offline}
              onChange={(e) =>
                onUpdatePrefs({ sound_buddy_offline: (e.target as HTMLInputElement).checked })
              }
            />
            Friend offline
          </label>
        </div>
        <label className="field">
          <span className="field-label">Volume ({Math.round(prefs.sound_volume * 100)}%)</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={prefs.sound_volume}
            onInput={(e) =>
              onUpdatePrefs({ sound_volume: Number((e.target as HTMLInputElement).value) })
            }
          />
        </label>
      </div>

      <div className="settings-section">
        <span className="settings-section-title">System Tray &amp; Startup</span>
        <div className="stack" style={{ gap: "6px" }}>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={prefs.minimize_to_tray}
              onChange={(e) =>
                onUpdatePrefs({ minimize_to_tray: (e.target as HTMLInputElement).checked })
              }
            />
            Minimize to system tray instead of taskbar
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={prefs.close_to_tray}
              onChange={(e) =>
                onUpdatePrefs({ close_to_tray: (e.target as HTMLInputElement).checked })
              }
            />
            Keep running in tray when closing the window
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={!autostartSupported}
              checked={autostartEnabled}
              onChange={(e) =>
                void handleToggleAutostart((e.target as HTMLInputElement).checked)
              }
            />
            Launch Campfire automatically when you log in
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={prefs.start_minimized}
              onChange={(e) =>
                onUpdatePrefs({ start_minimized: (e.target as HTMLInputElement).checked })
              }
            />
            Start minimized to tray
          </label>
        </div>
      </div>

      {account && (
        <div className="settings-section">
          <div className="row-between" style={{ flexWrap: "wrap", gap: "8px" }}>
            <span className="settings-section-title">Server Push &amp; Quiet Hours</span>
            {accounts.length > 1 && (
              <select
                className="select"
                aria-label="Account for push preferences"
                style={{ width: "auto", maxWidth: "100%", minWidth: 0 }}
                value={account.accountKey}
                onChange={(e) => onSelectAccountKey((e.target as HTMLSelectElement).value)}
              >
                {accounts.map((acc) => (
                  <option key={acc.accountKey} value={acc.accountKey}>
                    {acc.payload.server_name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="muted" style={{ fontSize: "0.78em" }}>
            Applies to WebPush and UnifiedPush alerts sent by <strong>{account.payload.server_name}</strong>. No message plaintext is sent to push relays.
          </div>
          <div className="stack" style={{ gap: "6px" }}>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={pushEnabled}
                onChange={(e) => setPushEnabled((e.target as HTMLInputElement).checked)}
              />
              Enable server push alerts
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                disabled={!pushEnabled}
                checked={sparksEnabled}
                onChange={(e) => setSparksEnabled((e.target as HTMLInputElement).checked)}
              />
              Notify on hearth sparks
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                disabled={!pushEnabled}
                checked={litEnabled}
                onChange={(e) => setLitEnabled((e.target as HTMLInputElement).checked)}
              />
              Notify when a campfire gets lit
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                disabled={!pushEnabled}
                checked={quietEnabled}
                onChange={(e) => setQuietEnabled((e.target as HTMLInputElement).checked)}
              />
              Pause push alerts during quiet hours
            </label>
          </div>
          {quietEnabled && (
            <div className="settings-grid">
              <label className="field">
                <span className="field-label">Quiet Hours Start</span>
                <input
                  type="time"
                  className="input"
                  value={quietStart}
                  onInput={(e) => setQuietStart((e.target as HTMLInputElement).value)}
                />
              </label>
              <label className="field">
                <span className="field-label">Quiet Hours End</span>
                <input
                  type="time"
                  className="input"
                  value={quietEnd}
                  onInput={(e) => setQuietEnd((e.target as HTMLInputElement).value)}
                />
              </label>
            </div>
          )}
          <div className="pill-row">
            <button
              type="button"
              className="btn sm primary"
              disabled={pushBusy}
              onClick={() => void handleSavePushPrefs()}
            >
              {pushBusy ? "Saving…" : "Save Push Preferences"}
            </button>
            {pushMsg && pushMsg.kind === "success" && (
              <span className="trust-pill verified" role="status">
                {pushMsg.text}
              </span>
            )}
          </div>
          {pushMsg && pushMsg.kind === "danger" && (
            <div className="alert alert-danger" role="alert">
              {pushMsg.text}
            </div>
          )}

          {pushSubs.length > 0 && (
            <div className="stack" style={{ gap: "6px" }}>
              <span className="field-label">Registered Push Endpoints</span>
              {pushSubs.map((sub) => (
                <div key={sub.subscription_id} className="row-between device-row">
                  <div className="stack" style={{ gap: "2px" }}>
                    <strong>{sub.transport}</strong>
                    <span className="muted" style={{ fontSize: "0.75em", wordBreak: "break-all" }}>
                      {sub.endpoint} · Added {formatShortTimestamp(sub.created_at)}
                    </span>
                  </div>
                  {confirmSubId === sub.subscription_id ? (
                    <div className="pill-row">
                      <button
                        type="button"
                        className="btn sm danger"
                        onClick={() => void handleDeleteSub(sub.subscription_id)}
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => setConfirmSubId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn sm danger"
                      onClick={() => setConfirmSubId(sub.subscription_id)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
