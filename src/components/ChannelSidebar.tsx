import { useState } from "preact/hooks";
import type { HearthStatus, PresenceStatus } from "@campfire/sdk/browser";
import type { AccountRuntimeState } from "../services/accountManager";
import { userInitials } from "../services/avatarCache";
import type { ConversationRef, DisplayPresence, MediaState, MetaContact, RemoteActivity } from "../types";
import { sanitizeSingleLineText } from "../utils/chatFormat";
import { isConversationRowActive, isMediaChannelRowActive } from "../utils/channelSelection";
import { VoiceDock } from "./VoiceDock";
import { formatTrustTierLabel, partitionPendingFriends, resolveSparkActionTarget } from "./sidebarHelpers";
import {
  IconFlame,
  IconGamepad,
  IconHash,
  IconPlus,
  IconShield,
  IconUsers,
  IconVideo,
  IconVolume,
  IconVolumeOff,
} from "./Icons";

interface ChannelSidebarProps {
  open?: boolean;
  mode: "home" | "server";
  accounts: AccountRuntimeState[];
  activeAccount?: AccountRuntimeState;
  activeConversation: ConversationRef | null;
  metaContacts: MetaContact[];
  hearthStatus: HearthStatus | null;
  avatarUrls: Map<string, string>;
  remoteActivities?: Map<string, RemoteActivity>;
  mediaState?: MediaState;
  showMediaStage?: boolean;
  collapseOffline: boolean;
  globalPresence: PresenceStatus;
  soundsEnabled: boolean;
  userRole?: string;
  onToggleCollapseOffline: () => void;
  onSelectConversation: (ref: ConversationRef) => void;
  onJoinMediaChannel?: (accountKey: string, channelId: string, title: string) => void;
  onFocusMediaStage?: () => void;
  onToggleMediaMic?: () => void;
  onToggleMediaDeafen?: () => void;
  onToggleMediaCam?: () => void;
  onToggleMediaScreenShare?: () => void;
  onDisconnectMedia?: () => void;
  onStartDm?: (accountKey: string, peerUserId: string, peerName: string) => void;
  onOpenGroupDm: () => void;
  onOpenMetaContact: () => void;
  onSelectMetaContact?: (contact: MetaContact) => void;
  onAcceptFriend: (accountKey: string, peerUserId: string) => void;
  onDeclineFriend?: (accountKey: string, peerUserId: string) => void;
  onBlockFriendSpam?: (accountKey: string, peerUserId: string) => void;
  onSendFriendRequest: (accountKey: string, handle: string) => Promise<void>;
  onToggleSpark: (accountKey: string, channelId: string, active: boolean) => void;
  onOpenAdmin: () => void;
  onCyclePresence: () => void;
  onToggleMute: () => void;
}

function formatConnectionLabel(conn: string): string {
  switch (conn) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting…";
    case "reconnecting":
      return "Reconnecting…";
    case "auth_required":
      return "Sign-in needed";
    case "offline":
      return "Offline";
    default:
      return conn;
  }
}

function formatPresenceLabel(status: PresenceStatus): string {
  switch (status) {
    case "online":
      return "Online";
    case "idle":
      return "Idle";
    case "dnd":
      return "Do Not Disturb";
    default:
      return status;
  }
}

function presenceOf(raw: string | null | undefined, isFederated?: boolean): DisplayPresence {
  if (isFederated && !raw) return "unknown";
  if (raw === "online" || raw === "idle" || raw === "dnd" || raw === "offline") return raw;
  return "offline";
}

export function ChannelSidebar({
  open = false,
  mode,
  accounts,
  activeAccount,
  activeConversation,
  metaContacts,
  hearthStatus,
  avatarUrls,
  remoteActivities,
  mediaState,
  showMediaStage = false,
  collapseOffline,
  globalPresence,
  soundsEnabled,
  userRole,
  onToggleCollapseOffline,
  onSelectConversation,
  onJoinMediaChannel,
  onFocusMediaStage,
  onToggleMediaMic,
  onToggleMediaDeafen,
  onToggleMediaCam,
  onToggleMediaScreenShare,
  onDisconnectMedia,
  onStartDm,
  onOpenGroupDm,
  onOpenMetaContact,
  onSelectMetaContact,
  onAcceptFriend,
  onDeclineFriend,
  onBlockFriendSpam,
  onSendFriendRequest,
  onToggleSpark,
  onOpenAdmin,
  onCyclePresence,
  onToggleMute,
}: ChannelSidebarProps) {
  const [friendHandle, setFriendHandle] = useState("");
  const [friendAccountKey, setFriendAccountKey] = useState("");
  const [addingFriend, setAddingFriend] = useState(false);

  const selectedFriendAcc =
    accounts.find((a) => a.accountKey === friendAccountKey) ?? activeAccount ?? accounts[0];

  const isSelected = (ak: string, cid: string) =>
    isConversationRowActive({
      accountKey: ak,
      channelId: cid,
      activeConversation,
      showMediaStage,
    });

  const isPrivileged = Boolean(
    userRole && ["owner", "admin", "moderator", "mod"].includes(userRole.toLowerCase()),
  );

  const renderHome = () => {
    const onlineFriends: Array<{ acc: AccountRuntimeState; f: AccountRuntimeState["friends"][number]; pres: DisplayPresence }> = [];
    const offlineFriends: Array<{ acc: AccountRuntimeState; f: AccountRuntimeState["friends"][number]; pres: DisplayPresence }> = [];
    const { pendingFriends, filteredRequests } = partitionPendingFriends(accounts);

    for (const acc of accounts) {
      for (const f of acc.friends) {
        if (f.status !== "accepted" && f.status !== "friends" && f.status) continue;
        const pres = presenceOf(f.presence, Boolean(f.peer_domain && f.peer_domain !== acc.payload.home_domain));
        if (pres === "offline") {
          offlineFriends.push({ acc, f, pres });
        } else {
          onlineFriends.push({ acc, f, pres });
        }
      }
    }

    const dmThreads = accounts.flatMap((acc) => acc.dms.map((dm) => ({ acc, dm })));

    return (
      <>
        <div className="sidebar-header">
          <div style={{ minWidth: 0 }}>
            <div className="sidebar-title">Home</div>
            <div className="sidebar-subtitle">
              {accounts.length} {accounts.length === 1 ? "account" : "accounts"} connected
            </div>
          </div>
          <div style={{ display: "flex", gap: "4px" }}>
            <button type="button" className="icon-btn" title="New Group DM" aria-label="New Group DM" onClick={onOpenGroupDm}>
              <IconPlus size={16} />
            </button>
            <button type="button" className="icon-btn" title="Meta-Contacts" aria-label="Manage Meta-Contacts" onClick={onOpenMetaContact}>
              <IconUsers size={16} />
            </button>
          </div>
        </div>

        <div className="sidebar-scroll">
          {accounts.length > 0 && (
            <form
              style={{ display: "flex", flexDirection: "column", gap: "4px", marginBottom: "6px" }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!friendHandle.trim() || !selectedFriendAcc) return;
                setAddingFriend(true);
                try {
                  await onSendFriendRequest(selectedFriendAcc.accountKey, friendHandle.trim());
                  setFriendHandle("");
                } finally {
                  setAddingFriend(false);
                }
              }}
            >
              {accounts.length > 1 && (
                <select
                  className="select"
                  aria-label="Account for friend request"
                  style={{ padding: "4px 6px", fontSize: "0.78em" }}
                  value={selectedFriendAcc?.accountKey ?? ""}
                  onChange={(e) => setFriendAccountKey((e.target as HTMLSelectElement).value)}
                >
                  {accounts.map((a) => (
                    <option key={a.accountKey} value={a.accountKey}>
                      {a.payload.server_name} (@{a.payload.username})
                    </option>
                  ))}
                </select>
              )}
              <div style={{ display: "flex", gap: "4px" }}>
                <input
                  type="text"
                  className="input"
                  aria-label="Friend handle"
                  style={{ padding: "5px 8px", fontSize: "0.82em" }}
                  placeholder="Handle or campfire://contact/..."
                  value={friendHandle}
                  onInput={(e) => setFriendHandle((e.target as HTMLInputElement).value)}
                />
                <button type="submit" className="btn sm" disabled={addingFriend || !friendHandle.trim()}>
                  Add
                </button>
              </div>
            </form>
          )}

          {pendingFriends.length > 0 && (
            <>
              <div className="sidebar-section-header">
                <span>Pending Requests ({pendingFriends.length})</span>
              </div>
              {pendingFriends.map(({ acc, f }) => (
                <div key={`${acc.accountKey}:${f.peer_user_id}`} className="nav-row">
                  <span className="nav-row-label">{f.display_name || f.peer_handle}</span>
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={!f.peer_user_id}
                    onClick={() => f.peer_user_id && onAcceptFriend(acc.accountKey, f.peer_user_id)}
                  >
                    Accept
                  </button>
                </div>
              ))}
            </>
          )}

          {filteredRequests.length > 0 && (
            <details className="sidebar-filtered-requests" style={{ margin: "6px 4px", fontSize: "0.84em" }}>
              <summary className="sidebar-section-header" style={{ cursor: "pointer" }}>
                <span>Filtered Requests ({filteredRequests.length})</span>
              </summary>
              <div className="muted" style={{ fontSize: "0.75em", padding: "2px 6px 6px" }}>
                Muted cold requests from unpeered servers. Remote avatars are not fetched until accepted.
              </div>
              {filteredRequests.map(({ acc, f }) => (
                <div
                  key={`q:${acc.accountKey}:${f.peer_user_id ?? f.id}`}
                  className="nav-row"
                  style={{ flexDirection: "column", alignItems: "stretch", gap: "4px", opacity: 0.9 }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                    <span className="avatar sm">{userInitials(f.display_name || f.peer_handle)}</span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="nav-row-label">{sanitizeSingleLineText(f.peer_handle)}</div>
                      <div className="muted" style={{ fontSize: "0.72em" }}>
                        {formatTrustTierLabel(f.intro_trust_tier)}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn sm primary"
                      disabled={!f.peer_user_id}
                      onClick={() => f.peer_user_id && onAcceptFriend(acc.accountKey, f.peer_user_id)}
                    >
                      Accept
                    </button>
                    {onDeclineFriend && (
                      <button
                        type="button"
                        className="btn sm"
                        disabled={!f.peer_user_id}
                        onClick={() => f.peer_user_id && onDeclineFriend(acc.accountKey, f.peer_user_id)}
                      >
                        Decline
                      </button>
                    )}
                    {onBlockFriendSpam && (
                      <button
                        type="button"
                        className="btn sm danger"
                        disabled={!f.peer_user_id}
                        onClick={() => f.peer_user_id && onBlockFriendSpam(acc.accountKey, f.peer_user_id)}
                      >
                        Block &amp; Flag Spam
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </details>
          )}

          {metaContacts.length > 0 && (
            <>
              <div className="sidebar-section-header">
                <span>Meta-Contacts ({metaContacts.length})</span>
              </div>
              {metaContacts.map((mc) => (
                <button
                  key={mc.id}
                  type="button"
                  className="nav-row"
                  title={`Open chat with ${mc.displayName}`}
                  onClick={() => onSelectMetaContact?.(mc)}
                >
                  <span className="avatar sm">{userInitials(mc.displayName)}</span>
                  <span className="nav-row-label">{mc.displayName}</span>
                  <span className="nav-row-meta">{mc.members.length} linked</span>
                </button>
              ))}
            </>
          )}

          <div className="sidebar-section-header">
            <span>Direct Messages ({dmThreads.length})</span>
          </div>
          {dmThreads.length === 0 && (
            <div className="muted" style={{ fontSize: "0.78em", padding: "4px 6px" }}>
              No direct messages yet.
            </div>
          )}
          {dmThreads.map(({ acc, dm }) => {
            const title = dm.peer_display_name || dm.peer_handle || "Direct Message";
            const avKey = `${acc.accountKey}::${dm.peer_id ?? ""}`;
            const av = dm.peer_id ? avatarUrls.get(avKey) : undefined;
            const rowActive = isSelected(acc.accountKey, dm.channel_id);
            return (
              <button
                key={`${acc.accountKey}:${dm.channel_id}`}
                type="button"
                className={`nav-row ${rowActive ? "active" : ""}`}
                aria-current={rowActive ? "page" : undefined}
                onClick={(e) => {
                  if (e.detail > 0) e.currentTarget.blur();
                  onSelectConversation({
                    accountKey: acc.accountKey,
                    channelId: dm.channel_id,
                    kind: dm.is_group ? "group_dm" : "dm",
                    title,
                    serverName: acc.payload.server_name,
                    peerUserId: dm.peer_id ?? undefined,
                    peerHandle: dm.peer_handle ?? undefined,
                    disappearingSeconds: dm.disappearing_ttl_seconds ?? undefined,
                  });
                }}
              >
                <span className="avatar sm">
                  {av ? <img src={av} alt={title} /> : userInitials(title)}
                </span>
                <span className="nav-row-label">{title}</span>
                {dm.unread_count > 0 && <span className="nav-unread">{dm.unread_count}</span>}
              </button>
            );
          })}

          <div className="sidebar-section-header">
            <span>Friends — Online ({onlineFriends.length})</span>
          </div>
          {onlineFriends.length === 0 && (
            <div className="muted" style={{ fontSize: "0.78em", padding: "4px 6px" }}>
              No friends online.
            </div>
          )}
          {onlineFriends.map(({ acc, f, pres }) => {
            const title = f.display_name || f.peer_handle;
            const av = avatarUrls.get(`${acc.accountKey}::${f.peer_user_id}`);
            const act = f.peer_user_id ? remoteActivities?.get(`${acc.accountKey}::${f.peer_user_id}`) : undefined;
            const actTitle = act ? sanitizeSingleLineText(act.title) : "";
            const matchingDm = acc.dms.find((d) => !d.is_group && d.peer_id === f.peer_user_id);
            const canOpen = Boolean(matchingDm || (onStartDm && f.peer_user_id));
            return (
              <button
                key={`${acc.accountKey}:${f.peer_user_id}`}
                type="button"
                className="nav-row"
                disabled={!canOpen}
                title={canOpen ? `Open DM with ${title}` : `${title} (${acc.payload.server_name})`}
                onClick={() => {
                  if (matchingDm) {
                    onSelectConversation({
                      accountKey: acc.accountKey,
                      channelId: matchingDm.channel_id,
                      kind: "dm",
                      title,
                      serverName: acc.payload.server_name,
                      peerUserId: f.peer_user_id ?? undefined,
                      peerHandle: f.peer_handle,
                    });
                  } else if (onStartDm && f.peer_user_id) {
                    onStartDm(acc.accountKey, f.peer_user_id, title);
                  }
                }}
              >
                <span className="avatar sm">
                  {av ? <img src={av} alt={title} /> : userInitials(title)}
                  <span className={`presence-dot ${pres}`} />
                </span>
                <span className="nav-row-label-wrap">
                  <span className="nav-row-label">{title}</span>
                  {actTitle && (
                    <span className="nav-activity">
                      <IconGamepad size={11} /> Playing {actTitle}
                    </span>
                  )}
                </span>
                <span className="nav-tag">{acc.payload.server_name.slice(0, 10)}</span>
              </button>
            );
          })}

          <div className="sidebar-section-header">
            <span>Offline ({offlineFriends.length})</span>
            <button type="button" onClick={onToggleCollapseOffline}>
              {collapseOffline ? "Show" : "Hide"}
            </button>
          </div>
          {!collapseOffline &&
            offlineFriends.map(({ acc, f }) => {
              const title = f.display_name || f.peer_handle;
              const matchingDm = acc.dms.find((d) => !d.is_group && d.peer_id === f.peer_user_id);
              const canOpen = Boolean(matchingDm || (onStartDm && f.peer_user_id));
              return (
                <button
                  key={`${acc.accountKey}:${f.peer_user_id}`}
                  type="button"
                  className="nav-row offline-friend"
                  disabled={!canOpen}
                  title={canOpen ? `Message ${title}` : title}
                  onClick={() => {
                    if (matchingDm) {
                      onSelectConversation({
                        accountKey: acc.accountKey,
                        channelId: matchingDm.channel_id,
                        kind: "dm",
                        title,
                        serverName: acc.payload.server_name,
                        peerUserId: f.peer_user_id ?? undefined,
                        peerHandle: f.peer_handle,
                      });
                    } else if (onStartDm && f.peer_user_id) {
                      onStartDm(acc.accountKey, f.peer_user_id, title);
                    }
                  }}
                >
                  <span className="avatar sm">
                    {userInitials(title)}
                    <span className="presence-dot offline" />
                  </span>
                  <span className="nav-row-label">{title}</span>
                  <span className="nav-tag">{acc.payload.server_name.slice(0, 10)}</span>
                </button>
              );
            })}
        </div>
      </>
    );
  };

  const renderServer = (acc: AccountRuntimeState) => {
    const campfireChannels = acc.channels.filter((c) => c.type === "campfire");
    const mediaChannels = acc.channels.filter((c) => c.type === "video" || c.type === "voice");
    const textChannels = acc.channels.filter(
      (c) => c.type !== "video" && c.type !== "voice" && c.type !== "campfire",
    );
    const litCount = hearthStatus?.sparks?.length ?? 0;
    const isAnyLit = Boolean(hearthStatus?.lit_channels?.some((lc) => lc.is_lit));
    const mySpark = hearthStatus?.my_spark ?? hearthStatus?.sparks?.find((s) => s.user_id === acc.payload.user_id);
    const sparkAction = resolveSparkActionTarget(acc.accountKey, acc.channels, activeConversation, mySpark);

    return (
      <>
        <div className="sidebar-header">
          <div style={{ minWidth: 0 }}>
            <div className="sidebar-title">{acc.payload.server_name}</div>
            <div className="sidebar-subtitle">@{acc.payload.username} · {formatConnectionLabel(acc.connection)}</div>
          </div>
          {isPrivileged && (
            <button type="button" className="icon-btn" title="Admin Panel" aria-label="Open Admin Panel" onClick={onOpenAdmin}>
              <IconShield size={16} />
            </button>
          )}
        </div>

        <div className="sidebar-scroll">
          <div className="hearth-strip">
            <div className="hearth-strip-top">
              <span className="hearth-lit-pill">
                <IconFlame size={13} />
                {isAnyLit ? "Campfire Lit" : "Hearth"}
              </span>
              <span className="muted" style={{ fontSize: "0.76em" }}>
                {litCount} {litCount === 1 ? "spark" : "sparks"}
              </span>
            </div>
            <div className="hearth-spark-row">
              <span>{mySpark ? "Your spark is lit" : "Signal availability"}</span>
              {sparkAction && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => onToggleSpark(acc.accountKey, sparkAction.channelId, sparkAction.active)}
                >
                  {sparkAction.active ? "Extinguish" : "Light Spark"}
                </button>
              )}
            </div>
          </div>

          <div className="sidebar-section-header">
            <span>Text Channels ({textChannels.length})</span>
          </div>
          {textChannels.length === 0 && (
            <div className="muted" style={{ fontSize: "0.78em", padding: "4px 6px" }}>
              No text channels available.
            </div>
          )}
          {textChannels.map((ch) => {
            const rs = acc.readStates.get(ch.id);
            const unread = rs?.unread_count ?? 0;
            const rowActive = isSelected(acc.accountKey, ch.id);
            return (
              <button
                key={ch.id}
                type="button"
                className={`nav-row ${rowActive ? "active" : ""}`}
                aria-current={rowActive ? "page" : undefined}
                onClick={(e) => {
                  if (e.detail > 0) e.currentTarget.blur();
                  onSelectConversation({
                    accountKey: acc.accountKey,
                    channelId: ch.id,
                    kind: "channel",
                    title: ch.name,
                    serverName: acc.payload.server_name,
                    channelKind: ch.type,
                    isArchived: Boolean(ch.is_archived),
                  });
                }}
              >
                <IconHash size={15} />
                <span className="nav-row-label">{ch.name}</span>
                {unread > 0 && <span className="nav-unread">{unread}</span>}
              </button>
            );
          })}

          <div className="sidebar-section-header">
            <span>Video Channels ({mediaChannels.length})</span>
          </div>
          {mediaChannels.length === 0 && (
            <div className="muted" style={{ fontSize: "0.78em", padding: "4px 6px" }}>
              No video channels yet.
            </div>
          )}
          {mediaChannels.map((ch) => {
            const isThisChannel = Boolean(
              mediaState &&
                mediaState.status !== "idle" &&
                mediaState.mode === "channel" &&
                mediaState.accountKey === acc.accountKey &&
                mediaState.channelId === ch.id,
            );
            const isActiveHere = Boolean(isThisChannel && mediaState?.status !== "error");
            const activeOccupantsMap = new Map<string, { userId: string; name: string }>();
            const resolveName = (uid: string, rawName: string): string => {
              const cleaned = sanitizeSingleLineText(rawName).trim();
              if (cleaned) return cleaned;
              if (uid.toLowerCase() === acc.payload.user_id.toLowerCase()) {
                return acc.payload.display_name || acc.payload.username || "You";
              }
              const friend = acc.friends.find((f) => f.peer_user_id?.toLowerCase() === uid.toLowerCase());
              return friend?.display_name || friend?.peer_handle || "Member";
            };
            for (const occ of acc.channelOccupants.get(ch.id) ?? []) {
              const key = occ.userId.toLowerCase();
              activeOccupantsMap.set(key, {
                userId: occ.userId,
                name: resolveName(occ.userId, occ.name),
              });
            }
            if (
              isThisChannel &&
              (mediaState?.status === "connected" || mediaState?.status === "reconnecting")
            ) {
              for (const p of mediaState.participants) {
                if (p.identity === "local-preview") continue;
                const uid = p.isLocal ? acc.payload.user_id : p.identity;
                const key = uid.toLowerCase();
                const display = p.isLocal
                  ? (acc.payload.display_name || acc.payload.username || p.name)
                  : resolveName(p.identity, p.name);
                activeOccupantsMap.set(key, { userId: uid, name: display });
              }
            }
            const activeOccupants = [...activeOccupantsMap.values()];
            const isRowActive = isMediaChannelRowActive({
              accountKey: acc.accountKey,
              channelId: ch.id,
              activeConversation,
              mediaState,
              showMediaStage,
            });
            return (
              <div key={ch.id} className="video-channel-item">
                <button
                  type="button"
                  className={`nav-row ${isRowActive ? "active" : ""}`}
                  aria-current={isRowActive ? "page" : undefined}
                  title={isActiveHere ? `Focus ${ch.name}` : `Join ${ch.name} (encrypted voice & video)`}
                  aria-label={`${isActiveHere ? "Focus" : "Join"} ${ch.name} video channel`}
                  onClick={(e) => {
                    if (e.detail > 0) e.currentTarget.blur();
                    if (isActiveHere && onFocusMediaStage) {
                      onFocusMediaStage();
                    } else if (onJoinMediaChannel) {
                      onJoinMediaChannel(acc.accountKey, ch.id, ch.name);
                    } else {
                      onSelectConversation({
                        accountKey: acc.accountKey,
                        channelId: ch.id,
                        kind: "channel",
                        title: ch.name,
                        serverName: acc.payload.server_name,
                        channelKind: ch.type,
                        isArchived: Boolean(ch.is_archived),
                      });
                    }
                  }}
                >
                  <IconVideo size={15} />
                  <span className="nav-row-label">{ch.name}</span>
                  {isThisChannel && mediaState?.status === "connected" && (
                    <span className="trust-pill verified">Live</span>
                  )}
                  {isThisChannel && (mediaState?.status === "connecting" || mediaState?.status === "reconnecting") && (
                    <span className="trust-pill warning">
                      {mediaState.status === "reconnecting" ? "Reconnecting" : "Connecting"}
                    </span>
                  )}
                  {isThisChannel && mediaState?.status === "error" && (
                    <span className="trust-pill danger">Error</span>
                  )}
                </button>
                {activeOccupants.length > 0 && (
                  <div className="video-channel-occupants" role="list" aria-label={`Active in ${ch.name}`}>
                    {activeOccupants.map((occ) => (
                      <div key={occ.userId} className="video-channel-occupant" role="listitem">
                        <span className="video-channel-occupant-dot" aria-hidden="true" />
                        <span className="video-channel-occupant-name">{occ.name}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          <div className="sidebar-section-header">
            <span>Campfires ({campfireChannels.length})</span>
          </div>
          {campfireChannels.length === 0 && (
            <div className="muted" style={{ fontSize: "0.78em", padding: "4px 6px" }}>
              No campfires yet.
            </div>
          )}
          {campfireChannels.map((ch) => {
            const rs = acc.readStates.get(ch.id);
            const unread = rs?.unread_count ?? 0;
            const rowActive = isSelected(acc.accountKey, ch.id);
            return (
              <button
                key={ch.id}
                type="button"
                className={`nav-row ${rowActive ? "active" : ""}`}
                aria-current={rowActive ? "page" : undefined}
                onClick={(e) => {
                  if (e.detail > 0) e.currentTarget.blur();
                  onSelectConversation({
                    accountKey: acc.accountKey,
                    channelId: ch.id,
                    kind: "channel",
                    title: ch.name,
                    serverName: acc.payload.server_name,
                    channelKind: ch.type,
                    isArchived: Boolean(ch.is_archived),
                  });
                }}
              >
                <IconFlame size={15} />
                <span className="nav-row-label">{ch.name}</span>
                {unread > 0 && <span className="nav-unread">{unread}</span>}
              </button>
            );
          })}
        </div>
      </>
    );
  };

  const primaryAcc = activeAccount ?? accounts[0];
  const selfAvatarUrl = primaryAcc
    ? avatarUrls.get(`${primaryAcc.accountKey}::${primaryAcc.payload.user_id}`)
    : undefined;

  return (
    <aside className={`channel-sidebar${open ? " open" : ""}`} aria-label="Channels and contacts">
      {mode === "server" && activeAccount ? renderServer(activeAccount) : renderHome()}

      {!showMediaStage &&
        mediaState &&
        (mediaState.status === "connecting" ||
          mediaState.status === "connected" ||
          mediaState.status === "reconnecting") && (
        <VoiceDock
          media={mediaState}
          onFocusStage={() => onFocusMediaStage?.()}
          onToggleMic={() => onToggleMediaMic?.()}
          onToggleDeafen={() => onToggleMediaDeafen?.()}
          onToggleCam={() => onToggleMediaCam?.()}
          onToggleScreenShare={() => onToggleMediaScreenShare?.()}
          onDisconnect={() => onDisconnectMedia?.()}
        />
      )}

      <div className="user-strip">
        <span className="avatar sm">
          {selfAvatarUrl ? (
            <img src={selfAvatarUrl} alt={primaryAcc?.payload.display_name || "Me"} />
          ) : (
            userInitials(primaryAcc?.payload.display_name || "Me")
          )}
          <span className={`presence-dot ${globalPresence}`} />
        </span>
        <div className="user-strip-info">
          <div className="user-strip-name">{primaryAcc?.payload.display_name || "Not signed in"}</div>
          <button
            type="button"
            className="user-strip-status"
            onClick={onCyclePresence}
            title="Click to cycle presence status"
          >
            {formatPresenceLabel(globalPresence)}
          </button>
        </div>
        <button
          type="button"
          className={`icon-btn ${!soundsEnabled ? "danger" : ""}`}
          title={soundsEnabled ? "Mute sounds" : "Unmute sounds"}
          aria-label={soundsEnabled ? "Mute sounds" : "Unmute sounds"}
          onClick={onToggleMute}
        >
          {soundsEnabled ? <IconVolume size={16} /> : <IconVolumeOff size={16} />}
        </button>
      </div>
    </aside>
  );
}
