import { useState } from "preact/hooks";
import { isServerExcluded, sanitizeHiddenAppIds } from "../../services/steamPresence";
import type { DesktopPreferences, RemoteActivity, SteamActivityVisibility } from "../../types";

export interface ActivityAccountSummary {
  accountKey: string;
  serverName: string;
  serverUrl: string;
}

interface ActivityTabProps {
  prefs: DesktopPreferences;
  accounts: ActivityAccountSummary[];
  currentSteamActivity?: RemoteActivity | null;
  onUpdatePrefs: (patch: Partial<DesktopPreferences>) => void;
}

export function ActivityTab({
  prefs,
  accounts,
  currentSteamActivity,
  onUpdatePrefs,
}: ActivityTabProps) {
  const [hiddenAppsText, setHiddenAppsText] = useState(
    (prefs.steam_activity_hidden_app_ids ?? []).join(", "),
  );
  const [invalidAppTokens, setInvalidAppTokens] = useState<string[]>([]);

  const excludedServers = prefs.steam_activity_excluded_servers ?? [];

  return (
    <div className="settings-section">
      <div className="row-between">
        <span className="settings-section-title">Steam Game Activity (Opt-In)</span>
        <span className={`trust-pill ${prefs.steam_activity_enabled ? "verified" : "archived"}`}>
          {prefs.steam_activity_enabled ? "On" : "Off by default"}
        </span>
      </div>

      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={prefs.steam_activity_enabled}
          onChange={(e) =>
            onUpdatePrefs({ steam_activity_enabled: (e.target as HTMLInputElement).checked })
          }
        />
        Detect running Steam games locally and share “Playing…” status
      </label>
      <div className="muted" style={{ fontSize: "0.78em" }}>
        Detection runs strictly offline on your computer using local Steam state — Campfire never contacts Steam servers.
      </div>

      <div className="settings-grid">
        <label className="field">
          <span className="field-label">Visibility</span>
          <select
            className="select"
            aria-label="Steam activity visibility"
            disabled={!prefs.steam_activity_enabled}
            value={prefs.steam_activity_visibility}
            onChange={(e) =>
              onUpdatePrefs({
                steam_activity_visibility: (e.target as HTMLSelectElement)
                  .value as SteamActivityVisibility,
              })
            }
          >
            <option value="friends_only">Friends only</option>
            <option value="server">All connected servers &amp; friends (unless excluded below)</option>
          </select>
        </label>

        <label className="field">
          <span className="field-label">Hidden Steam App IDs (comma-separated)</span>
          <input
            type="text"
            className="input"
            aria-label="Hidden Steam app IDs"
            disabled={!prefs.steam_activity_enabled}
            placeholder="e.g. 570, 730"
            value={hiddenAppsText}
            onInput={(e) => {
              const raw = (e.target as HTMLInputElement).value;
              setHiddenAppsText(raw);
              const tokens = raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
              const bad = tokens.filter((t) => {
                const n = Number(t);
                return !Number.isInteger(n) || n <= 0 || n > 2_147_483_647;
              });
              setInvalidAppTokens(bad);
              const parsed = sanitizeHiddenAppIds(tokens.map((s) => Number(s)));
              onUpdatePrefs({ steam_activity_hidden_app_ids: parsed });
            }}
          />
          <span className="muted" style={{ fontSize: "0.74em" }}>
            Find a game&apos;s numeric App ID in its Steam store URL (store.steampowered.com/app/<strong>ID</strong>).
          </span>
          {invalidAppTokens.length > 0 && (
            <span style={{ fontSize: "0.74em", color: "var(--cf-danger)" }} role="alert">
              Ignored invalid ID{invalidAppTokens.length === 1 ? "" : "s"}: {invalidAppTokens.join(", ")}
            </span>
          )}
        </label>
      </div>

      {prefs.steam_activity_enabled && currentSteamActivity && (
        <div className="row-between" style={{ gap: "8px", fontSize: "0.82em" }}>
          <span className="muted">
            Currently detected: <strong>{currentSteamActivity.title}</strong> (ID {currentSteamActivity.app_id})
          </span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              const nextIds = sanitizeHiddenAppIds([
                ...(prefs.steam_activity_hidden_app_ids ?? []),
                currentSteamActivity.app_id,
              ]);
              setHiddenAppsText(nextIds.join(", "));
              setInvalidAppTokens([]);
              onUpdatePrefs({ steam_activity_hidden_app_ids: nextIds });
            }}
          >
            Hide current game
          </button>
        </div>
      )}

      {accounts.length > 0 && (
        <div className="field">
          <span className="field-label">Exclude Servers from Game Activity</span>
          <span className="muted" style={{ fontSize: "0.74em" }}>
            Checked servers will NOT receive your game activity.
          </span>
          <div className="stack" style={{ gap: "2px" }}>
            {accounts.map((acc) => {
              const excluded = isServerExcluded(
                { accountKey: acc.accountKey, serverUrl: acc.serverUrl, connected: true },
                excludedServers,
              );
              return (
                <label key={acc.accountKey} className="checkbox-row">
                  <input
                    type="checkbox"
                    disabled={!prefs.steam_activity_enabled}
                    checked={excluded}
                    onChange={(e) => {
                      const checked = (e.target as HTMLInputElement).checked;
                      const next = new Set(prefs.steam_activity_excluded_servers ?? []);
                      if (checked) {
                        next.add(acc.serverUrl);
                      } else {
                        for (const entry of [...next]) {
                          if (
                            isServerExcluded(
                              { accountKey: acc.accountKey, serverUrl: acc.serverUrl, connected: true },
                              [entry],
                            )
                          ) {
                            next.delete(entry);
                          }
                        }
                      }
                      onUpdatePrefs({ steam_activity_excluded_servers: [...next] });
                    }}
                  />
                  {acc.serverName} ({acc.serverUrl})
                </label>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
