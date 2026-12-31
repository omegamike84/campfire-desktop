import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { PresenceStatus } from "@campfire/sdk/browser";
import type { AccountRuntimeState } from "../services/accountManager";
import { userInitials } from "../services/avatarCache";
import type {
  ConversationRef,
  DesktopPreferences,
  MediaState,
  MetaContact,
  RemoteActivity,
} from "../types";
import { sanitizeSingleLineText } from "../utils/chatFormat";
import { formatByteSize } from "../utils/filename";
import {
  consolidatePagerBuddies,
  resolvePagerRowOpenBehavior,
  type ConsolidatedPagerBuddy,
} from "../utils/pagerMode";
import type { P2pOfferState } from "./ChatView";
import type { ContextMenuItem } from "./ContextMenu";
import { formatTrustTierLabel } from "./sidebarHelpers";
import { VoiceDock } from "./VoiceDock";
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconFlame,
  IconFullLayout,
  IconGamepad,
  IconHash,
  IconPlus,
  IconSettings,
  IconVideo,
  IconVolumeOff,
} from "./Icons";

const PRESENCE_OPTIONS: Array<{ value: PresenceStatus; label: string; shortLabel: string }> = [
  { value: "online", label: "Online", shortLabel: "Online" },
  { value: "idle", label: "Idle", shortLabel: "Idle" },
  { value: "dnd", label: "Do Not Disturb", shortLabel: "DND" },
];

function PresencePicker({
  value,
  onChange,
}: {
  value: PresenceStatus;
  onChange: (next: PresenceStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const current = PRESENCE_OPTIONS.find((o) => o.value === value) ?? PRESENCE_OPTIONS[0];

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="presence-picker" ref={rootRef}>
      <button
        type="button"
        className={`presence-trigger status-${current.value}`}
        aria-label="Global Presence"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`presence-dot ${current.value}`} />
        <span>{current.shortLabel}</span>
        <IconChevronDown size={13} />
      </button>
      {open && (
        <div className="presence-menu" role="listbox" aria-label="Set global status">
          {PRESENCE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={opt.value === current.value}
              className={`presence-option${opt.value === current.value ? " active" : ""}`}
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
            >
              <span className={`presence-dot ${opt.value}`} />
              <span className="presence-option-label">{opt.label}</span>
              {opt.value === current.value && <IconCheck size={14} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export interface PagerModeViewProps {
  accounts: AccountRuntimeState[];
  metaContacts: MetaContact[];
  avatarUrls: Map<string, string>;
  remoteActivities: Map<string, RemoteActivity>;
  mediaState: MediaState;
  p2pStates: Map<string, P2pOfferState>;
  prefs: DesktopPreferences;
  activeConv: ConversationRef | null;
  onUpdatePrefs: (patch: Partial<DesktopPreferences>) => void;
  onSwitchToDesktop: () => void;
  onGlobalPresence: (status: PresenceStatus) => void;
  onSetAccountEnabled: (accountKey: string, enabled: boolean) => void;
  onSetAccountPresenceOverride: (accountKey: string, status: PresenceStatus | null) => void;
  onOpenServerFingerprint: (accountKey: string) => void;
  onOpenAdminForAccount: (accountKey: string) => void;
  onOpenAddAccount: () => void;
  onOpenSettings: () => void;
  onOpenNewGroupDm: () => void;
  onOpenConversation: (conv: ConversationRef, behavior: "pop_out" | "expand_desktop") => void;
  onEnsureDmAndOpen: (
    accountKey: string,
    peerUserId: string,
    displayName: string,
    peerHandle: string,
    metaContactId: string | undefined,
    isFederated: boolean,
    behavior: "pop_out" | "expand_desktop",
  ) => void;
  onContextMenu: (x: number, y: number, items: ContextMenuItem[]) => void;
  onStartCall: (accountKey: string, channelId: string, video: boolean, title: string) => void;
  onJoinVideoChannel: (accountKey: string, channelId: string, title: string) => void;
  onSendFile: (accountKey: string, channelId: string, p2p: boolean) => void;
  onVerifyFingerprint: (accountKey: string, peerUserId: string, peerName: string, channelId?: string) => void;
  onMergeMetaContact: (seed: {
    accountKey: string;
    peerUserId: string;
    handle: string;
    displayName: string;
  }) => void;
  onSplitMetaContact: (metaId: string) => void;
  onAddFriend: (accountKey: string, handle: string) => Promise<void>;
  onAcceptFriend: (accountKey: string, peerUserId: string) => void;
  onRemoveFriend: (accountKey: string, peerUserId: string) => void;
  onBlockUser: (accountKey: string, peerUserId: string, opts?: { reportSpam?: boolean }) => void;
  onToggleMute: (accountKey: string, channelId: string, muted: boolean) => void;
  onMarkRead: (accountKey: string, channelId: string) => void;
  onLeaveGroupDm: (accountKey: string, dmId: string) => void;
  onAcceptP2p: (transferId: string) => void;
  onCancelP2p: (transferId: string) => void;
  onFocusMediaStage: () => void;
  onToggleMediaMic: () => void;
  onToggleMediaDeafen: () => void;
  onToggleMediaCam: () => void;
  onToggleMediaScreenShare: () => void;
  onDisconnectMedia: () => void;
}

export function PagerModeView(props: PagerModeViewProps) {
  const [tab, setTab] = useState<"buddies" | "channels">("buddies");
  const [serverFilter, setServerFilter] = useState<string | null>(null);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const [friendHandle, setFriendHandle] = useState("");
  const [addAccountKey, setAddAccountKey] = useState("");
  const [addErr, setAddErr] = useState<string | null>(null);
  const [addingFriend, setAddingFriend] = useState(false);

  const visibleAccounts = useMemo(
    () => (serverFilter ? props.accounts.filter((a) => a.accountKey === serverFilter) : props.accounts),
    [props.accounts, serverFilter],
  );

  const roster = useMemo(
    () => consolidatePagerBuddies(props.accounts, props.metaContacts, serverFilter),
    [props.accounts, props.metaContacts, serverFilter],
  );

  const buddyUnread = useMemo(() => {
    let total = 0;
    for (const acc of visibleAccounts) {
      for (const dm of acc.dms) {
        if (!dm.muted) total += dm.unread_count || 0;
      }
    }
    return total;
  }, [visibleAccounts]);

  const channelUnread = useMemo(() => {
    let total = 0;
    for (const acc of visibleAccounts) {
      for (const rs of acc.readStates.values()) {
        if (!rs.muted) total += rs.unread_count || 0;
      }
    }
    return total;
  }, [visibleAccounts]);

  const activeP2pTransfers = useMemo(
    () =>
      [...props.p2pStates.values()].filter(
        (t) => t.status === "incoming" || t.status === "offering" || t.status === "transferring",
      ),
    [props.p2pStates],
  );

  const openBuddy = (
    f: ConsolidatedPagerBuddy,
    forcePopout = false,
    forceExpandDesktop = false,
  ) => {
    const behavior = resolvePagerRowOpenBehavior(
      props.prefs.pager_double_click_action,
      forcePopout,
      forceExpandDesktop,
    );
    setSelectedRowId(f.id);
    if (f.dmChannelId) {
      props.onOpenConversation(
        {
          accountKey: f.accountKey,
          channelId: f.dmChannelId,
          kind: "dm",
          title: f.displayName,
          serverName: f.serverName,
          peerUserId: f.peerUserId,
          peerHandle: f.peerHandle,
          metaContactId: f.metaContactId,
          isFederated: f.isFederated,
        },
        behavior,
      );
      return;
    }
    props.onEnsureDmAndOpen(
      f.accountKey,
      f.peerUserId,
      f.displayName,
      f.peerHandle,
      f.metaContactId,
      f.isFederated,
      behavior,
    );
  };

  const friendContextItems = (f: ConsolidatedPagerBuddy): ContextMenuItem[] => [
    { label: "Pop Out Chat", onClick: () => openBuddy(f, true, false) },
    { label: "Open in Desktop Mode", onClick: () => openBuddy(f, false, true) },
    { separator: true, label: "" },
    {
      label: "Start Audio Call",
      disabled: !f.dmChannelId,
      onClick: () => f.dmChannelId && props.onStartCall(f.accountKey, f.dmChannelId, false, f.displayName),
    },
    {
      label: "Start Video Call",
      disabled: !f.dmChannelId,
      onClick: () => f.dmChannelId && props.onStartCall(f.accountKey, f.dmChannelId, true, f.displayName),
    },
    {
      label: "Send Encrypted File",
      disabled: !f.dmChannelId,
      onClick: () => f.dmChannelId && props.onSendFile(f.accountKey, f.dmChannelId, false),
    },
    {
      label: "Send Direct P2P",
      disabled: !f.dmChannelId,
      onClick: () => f.dmChannelId && props.onSendFile(f.accountKey, f.dmChannelId, true),
    },
    { separator: true, label: "" },
    {
      label: "Verify Safety Fingerprint",
      onClick: () => props.onVerifyFingerprint(f.accountKey, f.peerUserId, f.displayName, f.dmChannelId),
    },
    f.metaContactId
      ? { label: "Split Meta-Contact", onClick: () => props.onSplitMetaContact(f.metaContactId!) }
      : {
          label: "Merge into Meta-Contact…",
          onClick: () =>
            props.onMergeMetaContact({
              accountKey: f.accountKey,
              peerUserId: f.peerUserId,
              handle: f.peerHandle,
              displayName: f.displayName,
            }),
        },
    {
      label: f.dmMuted ? "Unmute Conversation" : "Mute Conversation",
      disabled: !f.dmChannelId,
      onClick: () => f.dmChannelId && props.onToggleMute(f.accountKey, f.dmChannelId, !f.dmMuted),
    },
    { separator: true, label: "" },
    { label: "Remove Friend", danger: true, onClick: () => props.onRemoveFriend(f.accountKey, f.peerUserId) },
    { label: "Block User", danger: true, onClick: () => props.onBlockUser(f.accountKey, f.peerUserId) },
  ];

  const serverContextItems = (acc: AccountRuntimeState): ContextMenuItem[] => {
    const isPrivileged = Boolean(
      acc.role && ["owner", "admin", "moderator", "mod"].includes(acc.role.toLowerCase()),
    );
    const curOverride = acc.payload.presence_override ?? null;
    return [
      {
        label: acc.enabled ? "Disable Account" : "Enable Account",
        onClick: () => props.onSetAccountEnabled(acc.accountKey, !acc.enabled),
      },
      { separator: true, label: "" },
      {
        label: `${curOverride === null ? "● " : ""}Status: Follow Global`,
        onClick: () => props.onSetAccountPresenceOverride(acc.accountKey, null),
      },
      {
        label: `${curOverride === "online" ? "● " : ""}Status: Online`,
        onClick: () => props.onSetAccountPresenceOverride(acc.accountKey, "online"),
      },
      {
        label: `${curOverride === "idle" ? "● " : ""}Status: Idle`,
        onClick: () => props.onSetAccountPresenceOverride(acc.accountKey, "idle"),
      },
      {
        label: `${curOverride === "dnd" ? "● " : ""}Status: Do Not Disturb`,
        onClick: () => props.onSetAccountPresenceOverride(acc.accountKey, "dnd"),
      },
      { separator: true, label: "" },
      {
        label: "Verify Server Fingerprint",
        onClick: () => props.onOpenServerFingerprint(acc.accountKey),
      },
      ...(isPrivileged
        ? [
            {
              label: "Open Admin Panel",
              onClick: () => props.onOpenAdminForAccount(acc.accountKey),
            },
          ]
        : []),
    ];
  };

  const handleAddFriendSubmit = async (e: Event) => {
    e.preventDefault();
    const targetAcc = addAccountKey || props.accounts[0]?.accountKey;
    if (!targetAcc || !friendHandle.trim()) return;
    setAddErr(null);
    setAddingFriend(true);
    try {
      await props.onAddFriend(targetAcc, friendHandle.trim());
      setFriendHandle("");
    } catch (err) {
      setAddErr(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingFriend(false);
    }
  };

  const renderBuddyRow = (f: ConsolidatedPagerBuddy, offline: boolean) => {
    const av = props.avatarUrls.get(`${f.accountKey}::${f.peerUserId}`);
    const act = props.remoteActivities.get(`${f.accountKey}::${f.peerUserId}`);
    const actTitle = act ? sanitizeSingleLineText(act.title) : "";
    const isActive = Boolean(
      f.dmChannelId &&
        props.activeConv?.accountKey === f.accountKey &&
        props.activeConv?.channelId === f.dmChannelId,
    );
    const cls = [
      "pager-buddy-row",
      isActive ? "active" : "",
      selectedRowId === f.id ? "selected" : "",
      offline ? "offline" : "",
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <button
        key={f.id}
        type="button"
        className={cls}
        onClick={() => setSelectedRowId(f.id)}
        onDblClick={() => openBuddy(f)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            openBuddy(f);
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setSelectedRowId(f.id);
          props.onContextMenu(e.clientX, e.clientY, friendContextItems(f));
        }}
      >
        <span className="avatar sm">
          {av && !offline ? <img src={av} alt="" /> : userInitials(f.displayName)}
          <span className={`presence-dot ${offline ? "offline" : f.presence}`} />
        </span>
        <span className="pager-buddy-meta">
          <span className="pager-buddy-name">{f.displayName}</span>
          <span className="pager-buddy-sub">
            {actTitle ? (
              <span className="nav-activity">
                <IconGamepad size={11} /> Playing {actTitle}
              </span>
            ) : f.presence === "unknown" ? (
              "Federated (status private)"
            ) : (
              f.peerHandle
            )}
          </span>
        </span>
        {f.unreadCount > 0 && <span className="nav-unread">{f.unreadCount}</span>}
        <span className="pager-server-tag">
          {f.metaContactId && f.members ? `${f.members.length} accts` : f.serverName.slice(0, 10)}
        </span>
      </button>
    );
  };

  return (
    <div className="pager-shell" role="region" aria-label="Campfire Pager Mode">
      <header className="pager-header">
        <div className="pager-brand">
          <IconFlame size={17} />
          <span>Campfire</span>
          <span className="pager-mode-pill">Pager</span>
        </div>
        <div className="pager-header-actions">
          <button
            type="button"
            className="icon-btn"
            title="Switch to Desktop Mode (Ctrl+Shift+P)"
            aria-label="Switch to Desktop Mode"
            onClick={props.onSwitchToDesktop}
          >
            <IconFullLayout size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Add Account / Server"
            aria-label="Add Account or Server"
            onClick={props.onOpenAddAccount}
          >
            <IconPlus size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Settings"
            aria-label="Settings"
            onClick={props.onOpenSettings}
          >
            <IconSettings size={16} />
          </button>
        </div>
      </header>

      <div className="pager-presence-row">
        <PresencePicker value={props.prefs.global_presence} onChange={props.onGlobalPresence} />
        <div className="pager-server-pills" aria-label="Filter by server">
          {props.accounts.length > 1 && (
            <button
              type="button"
              className={`pager-server-pill${serverFilter === null ? " active" : ""}`}
              onClick={() => setServerFilter(null)}
              title="Show all servers"
            >
              All
            </button>
          )}
          {props.accounts.map((acc) => (
            <button
              key={acc.accountKey}
              type="button"
              className={`pager-server-pill${serverFilter === acc.accountKey ? " active" : ""}${!acc.enabled ? " disabled" : ""}`}
              title={`${acc.payload.server_name} (@${acc.payload.username}) — ${acc.connection}. Right-click for account options.`}
              onClick={() =>
                setServerFilter(serverFilter === acc.accountKey ? null : acc.accountKey)
              }
              onContextMenu={(e) => {
                e.preventDefault();
                props.onContextMenu(e.clientX, e.clientY, serverContextItems(acc));
              }}
            >
              <span className={`presence-dot ${acc.connection}`} />
              <span>{acc.payload.server_name.slice(0, 10)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="pager-tabs" role="tablist" aria-label="Pager views">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "buddies"}
          className={`pager-tab${tab === "buddies" ? " active" : ""}`}
          onClick={() => setTab("buddies")}
        >
          <span>Buddies &amp; DMs</span>
          {buddyUnread > 0 && <span className="nav-unread">{buddyUnread}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "channels"}
          className={`pager-tab${tab === "channels" ? " active" : ""}`}
          onClick={() => setTab("channels")}
        >
          <span>Channels</span>
          {channelUnread > 0 && <span className="nav-unread">{channelUnread}</span>}
        </button>
      </div>

      <div className="pager-scroll">
        {props.accounts.length === 0 && (
          <div className="empty-state" style={{ padding: "24px 16px" }}>
            <IconFlame size={28} />
            <div style={{ fontWeight: 600 }}>No accounts connected</div>
            <button type="button" className="btn primary sm" onClick={props.onOpenAddAccount}>
              Add Server / Account
            </button>
          </div>
        )}

        {props.accounts.length > 0 && tab === "buddies" && (
          <>
            <div className="pager-section-header">
              <span>Online ({roster.onlineFriends.length})</span>
            </div>
            {roster.onlineFriends.length === 0 && (
              <div className="muted pager-empty-note">No buddies online right now.</div>
            )}
            {roster.onlineFriends.map((f) => renderBuddyRow(f, false))}

            <div className="pager-section-header spaced">
              <span>Group DMs</span>
              <button
                type="button"
                className="icon-btn"
                title="New Group DM"
                aria-label="New Group DM"
                onClick={props.onOpenNewGroupDm}
              >
                <IconPlus size={14} />
              </button>
            </div>
            {visibleAccounts.flatMap((acc) =>
              acc.dms
                .filter((d) => d.is_group)
                .map((dm) => {
                  const key = `${acc.accountKey}::${dm.channel_id}`;
                  const title = dm.peer_display_name || `Group (${dm.participants.length})`;
                  const openGroup = (forcePopout = false, forceExpand = false) => {
                    const behavior = resolvePagerRowOpenBehavior(
                      props.prefs.pager_double_click_action,
                      forcePopout,
                      forceExpand,
                    );
                    setSelectedRowId(key);
                    props.onOpenConversation(
                      {
                        accountKey: acc.accountKey,
                        channelId: dm.channel_id,
                        kind: "group_dm",
                        title,
                        serverName: acc.payload.server_name,
                      },
                      behavior,
                    );
                  };
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`pager-buddy-row${selectedRowId === key ? " selected" : ""}`}
                      onClick={() => setSelectedRowId(key)}
                      onDblClick={() => openGroup()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          openGroup();
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setSelectedRowId(key);
                        props.onContextMenu(e.clientX, e.clientY, [
                          { label: "Pop Out Chat", onClick: () => openGroup(true, false) },
                          { label: "Open in Desktop Mode", onClick: () => openGroup(false, true) },
                          { separator: true, label: "" },
                          {
                            label: "Start Audio Call",
                            onClick: () => props.onStartCall(acc.accountKey, dm.channel_id, false, title),
                          },
                          {
                            label: "Start Video Call",
                            onClick: () => props.onStartCall(acc.accountKey, dm.channel_id, true, title),
                          },
                          {
                            label: "Send Encrypted File",
                            onClick: () => props.onSendFile(acc.accountKey, dm.channel_id, false),
                          },
                          {
                            label: dm.muted ? "Unmute Conversation" : "Mute Conversation",
                            onClick: () => props.onToggleMute(acc.accountKey, dm.channel_id, !dm.muted),
                          },
                          { separator: true, label: "" },
                          {
                            label: "Leave Group",
                            danger: true,
                            onClick: () => props.onLeaveGroupDm(acc.accountKey, dm.dm_id),
                          },
                        ]);
                      }}
                    >
                      <span className="avatar sm">G</span>
                      <span className="pager-buddy-meta">
                        <span className="pager-buddy-name">{title}</span>
                        <span className="pager-buddy-sub">{dm.participants.length} members</span>
                      </span>
                      {!dm.muted && dm.unread_count > 0 && (
                        <span className="nav-unread">{dm.unread_count}</span>
                      )}
                      <span className="pager-server-tag">{acc.payload.server_name.slice(0, 10)}</span>
                    </button>
                  );
                }),
            )}

            {(roster.pendingIncoming.length > 0 || roster.pendingOutgoing.length > 0) && (
              <>
                <div className="pager-section-header spaced">
                  <span>Pending ({roster.pendingIncoming.length + roster.pendingOutgoing.length})</span>
                </div>
                {roster.pendingIncoming.map((p) => (
                  <div key={`in-${p.accountKey}-${p.peerUserId}`} className="pager-pending-row">
                    <span className="pager-buddy-meta">
                      <span className="pager-buddy-name">{sanitizeSingleLineText(p.handle)}</span>
                      <span className="pager-buddy-sub">Incoming · {p.serverName}</span>
                    </span>
                    <button
                      type="button"
                      className="btn sm primary"
                      aria-label={`Accept ${p.handle}`}
                      onClick={() => props.onAcceptFriend(p.accountKey, p.peerUserId)}
                    >
                      <IconCheck size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      aria-label={`Decline ${p.handle}`}
                      onClick={() => props.onRemoveFriend(p.accountKey, p.peerUserId)}
                    >
                      <IconClose size={13} />
                    </button>
                  </div>
                ))}
                {roster.pendingOutgoing.map((p) => (
                  <div key={`out-${p.accountKey}-${p.peerUserId}`} className="pager-pending-row">
                    <span className="pager-buddy-meta">
                      <span className="pager-buddy-name">{sanitizeSingleLineText(p.handle)}</span>
                      <span className="pager-buddy-sub">Outgoing · {p.serverName}</span>
                    </span>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => props.onRemoveFriend(p.accountKey, p.peerUserId)}
                    >
                      Cancel
                    </button>
                  </div>
                ))}
              </>
            )}

            {roster.filteredIncoming.length > 0 && (
              <details className="sidebar-filtered-requests pager-filtered-group">
                <summary className="pager-section-header spaced" style={{ cursor: "pointer" }}>
                  <span>Filtered Requests ({roster.filteredIncoming.length})</span>
                </summary>
                <div className="muted pager-empty-note">
                  Muted cold requests from unpeered servers (no remote avatar fetches until accepted).
                </div>
                {roster.filteredIncoming.map((p) => (
                  <div key={`flt-${p.accountKey}-${p.peerUserId}`} className="pager-filtered-card">
                    <div className="pager-filtered-head">
                      <span className="avatar sm">{userInitials(p.handle)}</span>
                      <span className="pager-buddy-meta">
                        <span className="pager-buddy-name">{sanitizeSingleLineText(p.handle)}</span>
                        <span className="pager-buddy-sub">
                          {formatTrustTierLabel(p.tier)} · {p.serverName}
                        </span>
                      </span>
                    </div>
                    <div className="pager-filtered-actions">
                      <button
                        type="button"
                        className="btn sm primary"
                        aria-label={`Accept ${p.handle}`}
                        onClick={() => props.onAcceptFriend(p.accountKey, p.peerUserId)}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        aria-label={`Decline ${p.handle}`}
                        onClick={() => props.onRemoveFriend(p.accountKey, p.peerUserId)}
                      >
                        Decline
                      </button>
                      <button
                        type="button"
                        className="btn sm danger"
                        aria-label={`Block and flag ${p.handle} as spam`}
                        onClick={() => props.onBlockUser(p.accountKey, p.peerUserId, { reportSpam: true })}
                      >
                        Block &amp; Flag Spam
                      </button>
                    </div>
                  </div>
                ))}
              </details>
            )}

            <div className="pager-section-header spaced">
              <button
                type="button"
                className="pager-section-toggle"
                onClick={() =>
                  props.onUpdatePrefs({ collapse_offline_group: !props.prefs.collapse_offline_group })
                }
              >
                {props.prefs.collapse_offline_group ? (
                  <IconChevronRight size={13} />
                ) : (
                  <IconChevronDown size={13} />
                )}
                <span>Offline ({roster.offlineFriends.length})</span>
              </button>
            </div>
            {!props.prefs.collapse_offline_group &&
              roster.offlineFriends.map((f) => renderBuddyRow(f, true))}

            <form className="pager-add-friend" onSubmit={(e) => void handleAddFriendSubmit(e)}>
              {props.accounts.length > 1 && (
                <select
                  className="select"
                  aria-label="Account for friend request"
                  value={addAccountKey || props.accounts[0]?.accountKey || ""}
                  onChange={(e) => setAddAccountKey((e.target as HTMLSelectElement).value)}
                >
                  {props.accounts.map((a) => (
                    <option key={a.accountKey} value={a.accountKey}>
                      {a.payload.server_name} (@{a.payload.username})
                    </option>
                  ))}
                </select>
              )}
              <div className="pager-add-friend-row">
                <input
                  type="text"
                  className="input"
                  aria-label="Friend handle or contact card"
                  placeholder="Add handle or campfire://contact/..."
                  value={friendHandle}
                  onInput={(e) => setFriendHandle((e.target as HTMLInputElement).value)}
                />
                <button
                  type="submit"
                  className="btn sm primary"
                  disabled={addingFriend || !friendHandle.trim()}
                >
                  Add
                </button>
              </div>
              {addErr && (
                <div className="alert alert-danger" role="alert">
                  {addErr}
                </div>
              )}
            </form>
          </>
        )}

        {props.accounts.length > 0 &&
          tab === "channels" &&
          visibleAccounts.map((acc) => {
            const textChannels = acc.channels.filter(
              (c) => c.type !== "video" && c.type !== "voice" && c.type !== "campfire",
            );
            const videoChannels = acc.channels.filter(
              (c) => c.type === "video" || c.type === "voice",
            );
            const campfireChannels = acc.channels.filter((c) => c.type === "campfire");
            const renderChan = (
              ch: (typeof acc.channels)[number],
              icon: "hash" | "video" | "flame",
            ) => {
              const rs = acc.readStates.get(ch.id);
              const key = `${acc.accountKey}::${ch.id}`;
              const displayTitle = icon === "hash" ? `#${ch.name}` : ch.name;
              const openChan = (forcePopout = false, forceExpand = false) => {
                const behavior = resolvePagerRowOpenBehavior(
                  props.prefs.pager_double_click_action,
                  forcePopout,
                  forceExpand,
                );
                setSelectedRowId(key);
                props.onOpenConversation(
                  {
                    accountKey: acc.accountKey,
                    channelId: ch.id,
                    kind: "channel",
                    title: displayTitle,
                    serverName: acc.payload.server_name,
                    channelKind: ch.type,
                    isArchived: Boolean(ch.is_archived),
                  },
                  behavior,
                );
              };
              const occupants = icon === "video" ? (acc.channelOccupants.get(ch.id) ?? []) : [];
              const isLiveHere =
                icon === "video" &&
                props.mediaState.status !== "idle" &&
                props.mediaState.accountKey === acc.accountKey &&
                props.mediaState.channelId === ch.id;
              return (
                <div key={ch.id}>
                  <button
                    type="button"
                    className={`pager-buddy-row${selectedRowId === key ? " selected" : ""}`}
                    onClick={() => setSelectedRowId(key)}
                    onDblClick={() => openChan()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        openChan();
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setSelectedRowId(key);
                      props.onContextMenu(e.clientX, e.clientY, [
                        { label: "Pop Out Chat", onClick: () => openChan(true, false) },
                        { label: "Open in Desktop Mode", onClick: () => openChan(false, true) },
                        ...(icon === "video"
                          ? [
                              {
                                label: "Join Voice / Video",
                                onClick: () =>
                                  props.onJoinVideoChannel(acc.accountKey, ch.id, ch.name),
                              },
                            ]
                          : []),
                        { separator: true, label: "" },
                        {
                          label: rs?.muted ? "Unmute Channel" : "Mute Channel",
                          onClick: () => props.onToggleMute(acc.accountKey, ch.id, !rs?.muted),
                        },
                        {
                          label: "Mark as Read",
                          onClick: () => props.onMarkRead(acc.accountKey, ch.id),
                        },
                      ]);
                    }}
                  >
                    <span className="muted" style={{ display: "inline-flex" }}>
                      {icon === "video" ? (
                        <IconVideo size={15} />
                      ) : icon === "flame" ? (
                        <IconFlame size={15} />
                      ) : (
                        <IconHash size={15} />
                      )}
                    </span>
                    <span className="pager-buddy-meta">
                      <span className="pager-buddy-name">{ch.name}</span>
                    </span>
                    {isLiveHere && <span className="trust-pill verified">Live</span>}
                    {rs?.muted && (
                      <span className="muted" title="Muted" style={{ display: "inline-flex" }}>
                        <IconVolumeOff size={13} />
                      </span>
                    )}
                    {rs && !rs.muted && rs.unread_count > 0 && (
                      <span className="nav-unread">{rs.unread_count}</span>
                    )}
                  </button>
                  {icon === "video" && occupants.length > 0 && (
                    <div className="video-channel-occupants" role="list" aria-label={`Active in ${ch.name}`}>
                      {occupants.map((occ) => (
                        <div key={occ.userId} className="video-channel-occupant" role="listitem">
                          <span className="video-channel-occupant-dot" aria-hidden="true" />
                          <span className="video-channel-occupant-name">{occ.name || "Member"}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            };
            return (
              <div key={acc.accountKey} className="pager-server-group">
                <div className="pager-section-header spaced">
                  <span>{acc.payload.server_name}</span>
                  <span className="muted" style={{ fontWeight: 500 }}>
                    @{acc.payload.username}
                  </span>
                </div>
                {textChannels.map((ch) => renderChan(ch, "hash"))}
                {videoChannels.map((ch) => renderChan(ch, "video"))}
                {campfireChannels.map((ch) => renderChan(ch, "flame"))}
              </div>
            );
          })}
      </div>

      {activeP2pTransfers.length > 0 && (
        <div className="pager-p2p-bar" role="region" aria-label="Active P2P transfers">
          {activeP2pTransfers.map((t) => (
            <div key={t.transferId} className="pager-p2p-item">
              <div className="row-between" style={{ fontSize: "0.78em" }}>
                <span className="pager-buddy-name">{sanitizeSingleLineText(t.filename)}</span>
                <span className="muted">
                  {t.status === "incoming"
                    ? formatByteSize(t.sizeBytes)
                    : `${t.progressPct}%`}
                </span>
              </div>
              {t.status !== "incoming" && (
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${t.progressPct}%` }} />
                </div>
              )}
              <div className="row-start" style={{ gap: "4px" }}>
                {t.status === "incoming" && (
                  <button
                    type="button"
                    className="btn sm primary"
                    onClick={() => props.onAcceptP2p(t.transferId)}
                  >
                    Accept
                  </button>
                )}
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => props.onCancelP2p(t.transferId)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {props.mediaState.status !== "idle" && (
        <VoiceDock
          media={props.mediaState}
          onFocusStage={props.onFocusMediaStage}
          onToggleMic={props.onToggleMediaMic}
          onToggleDeafen={props.onToggleMediaDeafen}
          onToggleCam={props.onToggleMediaCam}
          onToggleScreenShare={props.onToggleMediaScreenShare}
          onDisconnect={props.onDisconnectMedia}
        />
      )}
    </div>
  );
}
