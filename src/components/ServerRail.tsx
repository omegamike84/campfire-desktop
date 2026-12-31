import type { AccountRuntimeState } from "../services/accountManager";
import { userInitials } from "../services/avatarCache";
import { IconCompactLayout, IconHome, IconPlus, IconSettings } from "./Icons";

interface ServerRailProps {
  accounts: AccountRuntimeState[];
  activeView: "home" | string; // "home" or accountKey
  homeUnreadCount: number;
  serverIcons: Map<string, string>;
  onSelectHome: () => void;
  onSelectAccount: (accountKey: string) => void;
  onAddServer: () => void;
  onSwitchToPagerMode?: () => void;
  onOpenSettings: () => void;
}

function accountUnread(acc: AccountRuntimeState): number {
  let total = 0;
  for (const rs of acc.readStates.values()) {
    if (!rs.muted) total += rs.unread_count || 0;
  }
  return total;
}

export function ServerRail({
  accounts,
  activeView,
  homeUnreadCount,
  serverIcons,
  onSelectHome,
  onSelectAccount,
  onAddServer,
  onSwitchToPagerMode,
  onOpenSettings,
}: ServerRailProps) {
  return (
    <nav className="server-rail" aria-label="Servers and accounts">
      <div className={`rail-item-wrap ${activeView === "home" ? "active" : ""}`}>
        <span className="rail-indicator" />
        <button
          type="button"
          className="rail-btn home-btn"
          title="Home — Friends & DMs"
          aria-label="Home — Friends and DMs"
          onClick={onSelectHome}
        >
          <IconHome size={20} />
          {homeUnreadCount > 0 && (
            <span className="rail-unread-badge">{homeUnreadCount > 99 ? "99+" : homeUnreadCount}</span>
          )}
        </button>
      </div>

      <div className="rail-divider" />

      {accounts.map((acc) => {
        const unread = accountUnread(acc);
        const iconUrl = serverIcons.get(acc.accountKey);
        const label = acc.payload.server_name || acc.payload.home_domain || acc.payload.username;
        return (
          <div key={acc.accountKey} className={`rail-item-wrap ${activeView === acc.accountKey ? "active" : ""}`}>
            <span className="rail-indicator" />
            <button
              type="button"
              className="rail-btn"
              title={`${label} (@${acc.payload.username}) — ${acc.connection}`}
              aria-label={label}
              onClick={() => onSelectAccount(acc.accountKey)}
            >
              {iconUrl ? <img src={iconUrl} alt={label} /> : <span>{userInitials(label)}</span>}
              <span className={`rail-status-dot ${acc.connection}`} />
              {unread > 0 && (
                <span className="rail-unread-badge">{unread > 99 ? "99+" : unread}</span>
              )}
            </button>
          </div>
        );
      })}

      <div className="rail-item-wrap">
        <button
          type="button"
          className="rail-btn action-btn"
          title="Add Server / Account"
          aria-label="Add Server or Account"
          onClick={onAddServer}
        >
          <IconPlus size={20} />
        </button>
      </div>

      <div className="rail-spacer" />

      {onSwitchToPagerMode && (
        <div className="rail-item-wrap">
          <button
            type="button"
            className="rail-btn"
            title="Switch to Pager Mode (Ctrl+Shift+P)"
            aria-label="Switch to Pager Mode"
            onClick={onSwitchToPagerMode}
          >
            <IconCompactLayout size={18} />
          </button>
        </div>
      )}

      <div className="rail-item-wrap">
        <button
          type="button"
          className="rail-btn"
          title="Settings"
          aria-label="Settings"
          onClick={onOpenSettings}
        >
          <IconSettings size={18} />
        </button>
      </div>
    </nav>
  );
}
