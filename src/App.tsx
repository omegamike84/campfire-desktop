import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { DmThread, HearthStatus, PresenceStatus } from "@campfire/sdk/browser";
import type { AccountManager, AccountRuntimeState } from "./services/accountManager";
import { AvatarCache } from "./services/avatarCache";
import {
  createEncryptedPoll,
  fetchDecryptedTraces,
  fetchHearthStatus,
  postBlobTrace,
  postNoteTrace,
  toggleHearthSpark,
} from "./services/desktopFeatures";
import { EmojiCache } from "./services/emojiCache";
import { AttachmentCache, isAllowedImageMagic, isSafeImageHeader } from "./services/fileTransfer";
import type { HotkeyService, HotkeyStatus } from "./services/hotkeyService";
import type { LiveKitJsMediaTransport } from "./services/mediaTransport";
import type { P2pTransferManager } from "./services/p2pTransfer";
import type { SteamPresenceService } from "./services/steamPresence";
import {
  storeSearchMessages,
  storeSetupPassphrase,
  storeUnlockPassphrase,
} from "./sdk/storeClient";
import {
  DEFAULT_PREFERENCES,
  INITIAL_MEDIA_STATE,
  type AttachmentMeta,
  type CachedMessage,
  type ChannelTraceView,
  type ConversationRef,
  type DesktopPreferences,
  type HistoryPageMeta,
  type IncomingCallInfo,
  type InspectorTab,
  type MediaState,
  type MetaContact,
  type RemoteActivity,
  type RetentionMode,
  type SearchHit,
  type SlashCommandItem,
} from "./types";
import { AppModals, type FingerprintModalState } from "./components/AppModals";
import { ChannelSidebar } from "./components/ChannelSidebar";
import { ChatView, type P2pOfferState } from "./components/ChatView";
import { InspectorDrawer } from "./components/InspectorDrawer";
import { MediaStage } from "./components/MediaStage";
import { OnboardingModal } from "./components/OnboardingModal";
import { ServerRail } from "./components/ServerRail";
import { UnlockScreen } from "./components/UnlockScreen";
import { VoiceDock } from "./components/VoiceDock";
import { IconFlame } from "./components/Icons";
import { useAccountLifecycle } from "./hooks/useAccountLifecycle";
import { useAccountSession } from "./hooks/useAccountSession";
import { useChatActions } from "./hooks/useChatActions";
import { useConversationController, type MemberEntry } from "./hooks/useConversationController";
import { useMediaController } from "./hooks/useMediaController";
import { convKey, emitStreamPopoutSync, usePopoutController } from "./hooks/usePopoutController";
import { sanitizeSingleLineText } from "./utils/chatFormat";

function peerKey(accountKey: string, userId: string): string {
  return `${accountKey}::${userId}`;
}

function shortPopoutHash(parts: string[]): string {
  const input = parts.join("\u001f");
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function formatHotkeyBadge(backend: HotkeyStatus["backend"]): string {
  switch (backend) {
    case "wayland-portal":
      return "Wayland Hotkeys";
    case "x11-xinput2":
      return "X11 Hotkeys";
    case "windows-rawinput":
    case "macos-cgeventtap":
      return "Global Hotkeys";
    default:
      return "Hotkeys Active";
  }
}

export function App() {
  const managerRef = useRef<AccountManager | null>(null);
  const attachmentCacheRef = useRef(new AttachmentCache());
  const avatarCacheRef = useRef(new AvatarCache());
  const emojiCacheRef = useRef(new EmojiCache());
  const p2pRef = useRef<P2pTransferManager | null>(null);
  const mediaRef = useRef<LiveKitJsMediaTransport | null>(null);
  const hotkeyRef = useRef<HotkeyService | null>(null);
  const steamRef = useRef<SteamPresenceService | null>(null);
  const prefsRef = useRef<DesktopPreferences>({ ...DEFAULT_PREFERENCES });
  const serverIconsRef = useRef<Map<string, string>>(new Map());
  const toastTimerRef = useRef<number | null>(null);
  const activeConvRef = useRef<ConversationRef | null>(null);
  const incomingCallRef = useRef<IncomingCallInfo | null>(null);
  const reloadMessagesRef = useRef<((ak: string, cid: string) => Promise<void>) | null>(null);
  const lockedCleanlyRef = useRef(false);

  const {
    keystore,
    setKeystore,
    prefs,
    setPrefs,
    customThemes,
    setCustomThemes,
    updatePrefs,
  } = useAccountLifecycle(prefsRef);

  const [accounts, setAccounts] = useState<AccountRuntimeState[]>([]);
  const [metaContacts, setMetaContacts] = useState<MetaContact[]>([]);
  const [activeView, setActiveView] = useState<"home" | string>("home");
  const [activeConv, setActiveConv] = useState<ConversationRef | null>(null);
  const [messagesByConv, setMessagesByConv] = useState<Map<string, CachedMessage[]>>(new Map());
  const [historyMetaByConv, setHistoryMetaByConv] = useState<Map<string, HistoryPageMeta>>(new Map());
  const [previewUrls, setPreviewUrls] = useState<Map<string, string>>(new Map());
  const [avatarUrls, setAvatarUrls] = useState<Map<string, string>>(new Map());
  const [serverIcons, setServerIcons] = useState<Map<string, string>>(new Map());
  const [customEmojisByAcc, setCustomEmojisByAcc] = useState<Map<string, Map<string, string>>>(new Map());
  const [hearthStatus, setHearthStatus] = useState<HearthStatus | null>(null);
  const [slashCommands, setSlashCommands] = useState<SlashCommandItem[]>([]);
  const [traces, setTraces] = useState<ChannelTraceView[]>([]);
  const [members, setMembers] = useState<MemberEntry[]>([]);
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searchScope, setSearchScope] = useState<"channel" | "server" | "all">("channel");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("members");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [p2pStates, setP2pStates] = useState<Map<string, P2pOfferState>>(new Map());
  const [mediaState, setMediaState] = useState<MediaState>({ ...INITIAL_MEDIA_STATE });
  const [showMediaStage, setShowMediaStage] = useState(false);
  const [hotkeyStatus, setHotkeyStatus] = useState<HotkeyStatus>({
    backend: "none",
    active: false,
    pttBinding: null,
    muteBinding: null,
    error: null,
    explanation: "Global hotkeys are inactive.",
  });
  const [incomingCall, setIncomingCall] = useState<IncomingCallInfo | null>(null);
  const [remoteActivities, setRemoteActivities] = useState<Map<string, RemoteActivity>>(new Map());
  const [toast, setToast] = useState<string | null>(null);

  const [showOnboarding, setShowOnboarding] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [showGroupDm, setShowGroupDm] = useState(false);
  const [manageGroupDm, setManageGroupDm] = useState<{ accountKey: string; dm: DmThread } | null>(null);
  const [focusMessageId, setFocusMessageId] = useState<string | null>(null);
  const [showMetaContact, setShowMetaContact] = useState(false);
  const [showPollModal, setShowPollModal] = useState(false);
  const [showArchiveModal, setShowArchiveModal] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; meta: AttachmentMeta } | null>(null);
  const [fpModal, setFpModal] = useState<FingerprintModalState | null>(null);

  const {
    messagesByConvRef,
    mediaStateRef,
    activeStreamPopoutsRef,
    streamPopoutIdentities,
    setStreamPopoutIdentities,
    queuePopoutSync,
  } = usePopoutController(messagesByConv, mediaState);

  useEffect(() => {
    activeConvRef.current = activeConv;
    managerRef.current?.setActiveConversation(
      activeConv ? { accountKey: activeConv.accountKey, channelId: activeConv.channelId } : null,
    );
  }, [activeConv]);

  useEffect(() => {
    incomingCallRef.current = incomingCall;
  }, [incomingCall]);

  useEffect(() => {
    if (!keystore?.unlocked) return;
    mediaRef.current?.setInputMode(prefs.input_mode);
    steamRef.current?.updateConfig({
      enabled: Boolean(prefs.steam_activity_enabled),
      visibility: prefs.steam_activity_visibility,
      excludedServers: prefs.steam_activity_excluded_servers ?? [],
      hiddenAppIds: prefs.steam_activity_hidden_app_ids ?? [],
    });
    const timer = window.setTimeout(() => {
      const wantsHotkeys =
        (prefs.input_mode === "push_to_talk" && Boolean(prefs.ptt_binding.trim())) ||
        Boolean(prefs.mute_binding.trim());
      void hotkeyRef.current?.configure({
        enabled: wantsHotkeys,
        inputMode: prefs.input_mode,
        pttBinding: prefs.ptt_binding,
        muteBinding: prefs.mute_binding,
        pttReleaseDelayMs: prefs.ptt_release_delay_ms,
      });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [
    keystore?.unlocked,
    prefs.input_mode,
    prefs.ptt_binding,
    prefs.mute_binding,
    prefs.ptt_release_delay_ms,
    prefs.steam_activity_enabled,
    prefs.steam_activity_visibility,
    prefs.steam_activity_excluded_servers,
    prefs.steam_activity_hidden_app_ids,
  ]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast((cur) => (cur === msg ? null : cur));
    }, 3600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      for (const url of serverIconsRef.current.values()) URL.revokeObjectURL(url);
      serverIconsRef.current.clear();
    };
  }, []);

  const clearPeerVerified = useCallback(
    (accountKey: string, userId: string) => {
      const pk = peerKey(accountKey, userId);
      const current = prefsRef.current.verified_peers ?? {};
      if (!(pk in current)) return;
      const nextPeers = { ...current };
      delete nextPeers[pk];
      updatePrefs({ verified_peers: nextPeers });
    },
    [updatePrefs],
  );

  const refreshServerIcon = useCallback((accountKey: string, acc: AccountRuntimeState) => {
    void acc.client
      .getServerIcon()
      .then((res) => {
        if (res.data && res.data.byteLength > 0) {
          const copy = new Uint8Array(res.data.byteLength);
          copy.set(res.data);
          const detectedMime = isAllowedImageMagic(copy);
          if (!detectedMime || !isSafeImageHeader(copy)) return;
          const url = URL.createObjectURL(new Blob([copy], { type: detectedMime }));
          const oldUrl = serverIconsRef.current.get(accountKey);
          if (oldUrl && oldUrl !== url) URL.revokeObjectURL(oldUrl);
          serverIconsRef.current.set(accountKey, url);
          setServerIcons((prev) => new Map(prev).set(accountKey, url));
        } else {
          const oldUrl = serverIconsRef.current.get(accountKey);
          if (oldUrl) {
            URL.revokeObjectURL(oldUrl);
            serverIconsRef.current.delete(accountKey);
          }
          setServerIcons((prev) => {
            if (!prev.has(accountKey)) return prev;
            const next = new Map(prev);
            next.delete(accountKey);
            return next;
          });
        }
      })
      .catch(() => {});
  }, []);

  const {
    handleSendTo,
    handleAttachDroppedToken,
    reloadMessagesFromServer,
    openPeerFingerprint,
    openServerFingerprint,
    handleAccountDeleted,
    handleRequestPreview,
    handleStartDm,
  } = useConversationController({
    managerRef,
    p2pRef,
    mediaRef,
    mediaStateRef,
    attachmentCacheRef,
    avatarCacheRef,
    emojiCacheRef,
    serverIconsRef,
    messagesByConvRef,
    activeConv,
    setActiveConv,
    setActiveView,
    setAccounts,
    setServerIcons,
    setMessagesByConv,
    setHistoryMetaByConv,
    setPreviewUrls,
    setAvatarUrls,
    setCustomEmojisByAcc,
    setSlashCommands,
    setTraces,
    setHearthStatus,
    setMembers,
    setUploadingAttachment,
    setShowMediaStage,
    setSidebarOpen,
    setFpModal,
    queuePopoutSync,
    clearPeerVerified,
    showToast,
  });

  useEffect(() => {
    reloadMessagesRef.current = (ak, cid) => reloadMessagesFromServer(ak, cid);
  }, [reloadMessagesFromServer]);

  useAccountSession({
    keystore,
    managerRef,
    p2pRef,
    mediaRef,
    hotkeyRef,
    steamRef,
    attachmentCacheRef,
    avatarCacheRef,
    emojiCacheRef,
    prefsRef,
    activeConvRef,
    mediaStateRef,
    incomingCallRef,
    messagesByConvRef,
    reloadMessagesRef,
    activeStreamPopoutsRef,
    lockedCleanlyRef,
    setAccounts,
    setCustomThemes,
    setPrefs,
    setInspectorOpen,
    setMetaContacts,
    setShowOnboarding,
    setMediaState,
    setShowMediaStage,
    setHotkeyStatus,
    setP2pStates,
    setMessagesByConv,
    setAvatarUrls,
    setCustomEmojisByAcc,
    setSlashCommands,
    setRemoteActivities,
    setIncomingCall,
    setFpModal,
    setStreamPopoutIdentities,
    clearPeerVerified,
    handleSendTo,
    queuePopoutSync,
    refreshServerIcon,
    showToast,
    updatePrefs,
  });

  const {
    mediaDevices,
    refreshMediaDevices,
    handleJoinVideoChannel,
    handleStartDmCall,
    handleAcceptIncomingCall,
    handleDeclineIncomingCall,
    handleToggleMediaMic,
    handleToggleMediaCam,
    handleToggleMediaDeafen,
    handleChangeScreenPreset,
    handleToggleMediaScreenShare,
    handleDisconnectMedia,
  } = useMediaController({
    managerRef,
    mediaRef,
    prefsRef,
    incomingCallRef,
    setIncomingCall,
    setShowMediaStage,
    setSidebarOpen,
    unlocked: Boolean(keystore?.unlocked),
    showToast,
  });

  const activeAccount = useMemo(() => {
    if (activeConv) return accounts.find((a) => a.accountKey === activeConv.accountKey);
    if (activeView !== "home") return accounts.find((a) => a.accountKey === activeView);
    return accounts[0];
  }, [accounts, activeView, activeConv]);

  const sidebarAccount = useMemo(() => {
    if (activeView !== "home") return accounts.find((a) => a.accountKey === activeView);
    return activeAccount;
  }, [accounts, activeView, activeAccount]);

  const homeUnread = useMemo(
    () => accounts.reduce((sum, a) => sum + a.dms.reduce((ds, d) => ds + (d.muted ? 0 : d.unread_count || 0), 0), 0),
    [accounts],
  );

  const activeMessages = activeConv ? messagesByConv.get(convKey(activeConv.accountKey, activeConv.channelId)) ?? [] : [];
  const activeHistoryMeta = activeConv ? historyMetaByConv.get(convKey(activeConv.accountKey, activeConv.channelId)) : undefined;

  const activeRetention: RetentionMode = useMemo(() => {
    if (!activeConv) return "archive";
    const convAcc = accounts.find((a) => a.accountKey === activeConv.accountKey);
    const dm = convAcc?.dms.find((d) => d.channel_id === activeConv.channelId);
    if (!dm) return "archive";
    if (dm.retention_mode === "delete_on_delivery") return "after_delivery";
    if (dm.retention_mode === "disappearing" || (dm.disappearing_ttl_seconds ?? 0) > 0) return "disappearing";
    return "archive";
  }, [activeConv, accounts]);

  const activeContactVerified = Boolean(
    activeConv?.peerUserId &&
      prefs.verified_peers?.[peerKey(activeConv.accountKey, activeConv.peerUserId)],
  );

  const userRole = useMemo(() => {
    if (!sidebarAccount) return undefined;
    if (sidebarAccount.role) return sidebarAccount.role;
    return members.find((m) => m.userId === sidebarAccount.payload.user_id)?.role;
  }, [sidebarAccount, members]);

  const mentionMembers = useMemo(
    () =>
      members.map((m) => ({
        username: m.username || m.name,
        displayName: m.name,
        isBot: m.isBot,
      })),
    [members],
  );

  const botNames = useMemo(
    () => members.filter((m) => m.isBot).map((m) => m.name),
    [members],
  );

  const {
    handleEdit,
    handleDelete,
    handleLoadOlder,
    handleAttachFile,
    handleVotePoll,
    handleClosePoll,
    handleReact,
  } = useChatActions({
    activeConv,
    activeAccount,
    messagesByConv,
    historyMetaByConv,
    managerRef,
    attachmentCacheRef,
    p2pRef,
    setMessagesByConv,
    setHistoryMetaByConv,
    setUploadingAttachment,
    handleSendTo,
    reloadMessagesFromServer,
    queuePopoutSync,
    showToast,
  });

  if (!keystore) {
    return (
      <div className="unlock-screen">
        <div className="muted">Starting Campfire Desktop...</div>
      </div>
    );
  }

  if (!keystore.unlocked) {
    return (
      <UnlockScreen
        status={keystore}
        onSetupPassphrase={async (pp) => setKeystore(await storeSetupPassphrase(pp))}
        onUnlockPassphrase={async (pp) => setKeystore(await storeUnlockPassphrase(pp))}
      />
    );
  }

  return (
    <div className={`desktop-shell${inspectorOpen ? "" : " no-inspector"}`}>
      <div
        className={`mobile-scrim${sidebarOpen ? " open" : ""}`}
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />

      <ServerRail
        accounts={accounts}
        activeView={activeView}
        homeUnreadCount={homeUnread}
        serverIcons={serverIcons}
        onSelectHome={() => {
          if (mediaStateRef.current.status === "error") handleDisconnectMedia();
          setActiveView("home");
        }}
        onSelectAccount={(ak) => {
          if (mediaStateRef.current.status === "error") handleDisconnectMedia();
          setActiveView(ak);
          const acc = accounts.find((a) => a.accountKey === ak);
          if (acc) void fetchHearthStatus(acc).then(setHearthStatus);
        }}
        onAddServer={() => setShowOnboarding(true)}
        onOpenSettings={() => setShowSettings(true)}
      />

      <ChannelSidebar
        open={sidebarOpen}
        mode={activeView === "home" ? "home" : "server"}
        accounts={accounts}
        activeAccount={sidebarAccount}
        activeConversation={activeConv}
        metaContacts={metaContacts}
        hearthStatus={hearthStatus}
        avatarUrls={avatarUrls}
        remoteActivities={remoteActivities}
        mediaState={mediaState}
        showMediaStage={showMediaStage}
        collapseOffline={prefs.collapse_offline_group}
        globalPresence={prefs.global_presence}
        soundsEnabled={prefs.sounds_enabled}
        userRole={userRole}
        onToggleCollapseOffline={() => updatePrefs({ collapse_offline_group: !prefs.collapse_offline_group })}
        onSelectConversation={(ref) => {
          if (mediaStateRef.current.status === "error") {
            handleDisconnectMedia();
          }
          setActiveConv(ref);
          setShowMediaStage(false);
          setSidebarOpen(false);
          const list = messagesByConvRef.current.get(convKey(ref.accountKey, ref.channelId));
          const lastId = list?.[list.length - 1]?.message_id ?? null;
          void managerRef.current?.markConversationRead(ref.accountKey, ref.channelId, lastId);
        }}
        onJoinMediaChannel={handleJoinVideoChannel}
        onFocusMediaStage={() => setShowMediaStage(true)}
        onToggleMediaMic={handleToggleMediaMic}
        onToggleMediaDeafen={handleToggleMediaDeafen}
        onToggleMediaCam={handleToggleMediaCam}
        onToggleMediaScreenShare={handleToggleMediaScreenShare}
        onDisconnectMedia={handleDisconnectMedia}
        onStartDm={handleStartDm}
        onOpenGroupDm={() => {
          setManageGroupDm(null);
          setShowGroupDm(true);
        }}
        onOpenMetaContact={() => {
          const hasAcceptedFriend = accounts.some((a) =>
            a.friends.some((f) => f.status === "accepted" && f.peer_user_id),
          );
          if (!hasAcceptedFriend) {
            showToast("Add at least one accepted friend before creating a Meta-Contact.");
            return;
          }
          setShowMetaContact(true);
        }}
        onSelectMetaContact={(mc) => {
          if (mediaStateRef.current.status === "error") {
            handleDisconnectMedia();
          }
          const first = mc.members[0];
          if (!first) return;
          const acc = accounts.find((a) => a.accountKey === first.accountKey);
          if (!acc) {
            showToast("That contact's server account is not connected.");
            return;
          }
          const matchingDm = acc.dms.find((d) => !d.is_group && d.peer_id === first.peerUserId);
          if (matchingDm) {
            setActiveConv({
              accountKey: acc.accountKey,
              channelId: matchingDm.channel_id,
              kind: "dm",
              title: mc.displayName,
              serverName: acc.payload.server_name,
              peerUserId: first.peerUserId,
              peerHandle: first.handle,
              metaContactId: mc.id,
            });
            setShowMediaStage(false);
            setSidebarOpen(false);
          } else {
            handleStartDm(acc.accountKey, first.peerUserId, mc.displayName);
          }
        }}
        onAcceptFriend={(ak, uid) => {
          const acc = managerRef.current?.getAccount(ak);
          if (!acc) return;
          void acc.client
            .acceptFriendRequest(uid)
            .then(() => managerRef.current?.refreshDirectoryState(ak))
            .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
        }}
        onSendFriendRequest={async (ak, handle) => {
          const acc = managerRef.current?.getAccount(ak);
          if (!acc) return;
          await acc.client.sendFriendRequest(handle);
          await managerRef.current?.refreshDirectoryState(ak);
          showToast(
            handle.trim().toLowerCase().startsWith("campfire://contact/")
              ? "Friend request sent via PQ Contact Card"
              : `Friend request sent to ${handle}`,
          );
        }}
        onToggleSpark={(ak, cid, active) => {
          const acc = managerRef.current?.getAccount(ak);
          if (!acc) return;
          void toggleHearthSpark(acc, cid, active)
            .then(() => fetchHearthStatus(acc).then(setHearthStatus))
            .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
        }}
        onOpenAdmin={() => setShowAdmin(true)}
        onCyclePresence={() => {
          const order: PresenceStatus[] = ["online", "idle", "dnd"];
          const next = order[(order.indexOf(prefs.global_presence) + 1) % order.length];
          updatePrefs({ global_presence: next });
          void managerRef.current?.setGlobalPresence(next, true);
        }}
        onToggleMute={() => updatePrefs({ sounds_enabled: !prefs.sounds_enabled })}
      />

      {showMediaStage && mediaState.status !== "idle" ? (
        <MediaStage
          state={mediaState}
          devices={mediaDevices}
          selectedInput={prefs.audio_input || prefs.input_device || "Default"}
          selectedOutput={prefs.audio_output || prefs.output_device || "Default"}
          selectedVideo={prefs.video_device || "Default"}
          hotkeyActiveLabel={hotkeyStatus.active ? formatHotkeyBadge(hotkeyStatus.backend) : null}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((o) => !o)}
          streamPopoutIdentities={streamPopoutIdentities}
          onPopoutFrame={(identity, name, frameDataUrl) => {
            if (!mediaState.accountKey || !mediaState.channelId) return;
            emitStreamPopoutSync({
              accountKey: mediaState.accountKey,
              channelId: mediaState.channelId,
              streamerIdentity: identity,
              streamerName: name,
              active: true,
              frameDataUrl,
            });
          }}
          onToggleMic={handleToggleMediaMic}
          onToggleDeafen={handleToggleMediaDeafen}
          onToggleCam={handleToggleMediaCam}
          onToggleScreenShare={handleToggleMediaScreenShare}
          onChangeScreenPreset={handleChangeScreenPreset}
          onDisconnect={handleDisconnectMedia}
          onSetVolume={(id, vol) => mediaRef.current?.setParticipantVolume(id, vol)}
          onSetLocalMute={(id, muted) => mediaRef.current?.setParticipantMuted(id, muted)}
          onSetScreenWatched={(id, watched) => mediaRef.current?.setScreenWatched(id, watched)}
          onSetSpotlight={(id) => mediaRef.current?.setSpotlight(id)}
          onVisibleCameraTilesChange={(visible) =>
            mediaRef.current?.setVisibleCameraTiles(visible)
          }
          subscribeSpeaking={(listener) =>
            mediaRef.current ? mediaRef.current.onSpeakingChange(listener) : () => {}
          }
          onPopoutStream={(tile) => {
            if (!mediaState.accountKey || !mediaState.channelId) return;
            const ak = mediaState.accountKey;
            const cid = mediaState.channelId;
            const streamTitle = sanitizeSingleLineText(`${tile.name} — ${mediaState.title}`) || "Stream";
            const popoutId = `stream-${shortPopoutHash([ak, cid, tile.identity])}`;
            void invoke("open_popout_window", {
              popoutId,
              title: streamTitle,
              accountKey: ak,
              channelId: cid,
              kind: "stream",
              streamerIdentity: tile.identity,
            })
              .then(() => {
                const mapKey = `${ak}::${cid}::${tile.identity}`;
                activeStreamPopoutsRef.current.set(mapKey, {
                  accountKey: ak,
                  channelId: cid,
                  identity: tile.identity,
                  name: tile.name,
                  label: popoutId,
                });
                setStreamPopoutIdentities([...activeStreamPopoutsRef.current.values()].map((e) => e.identity));
                emitStreamPopoutSync({
                  accountKey: ak,
                  channelId: cid,
                  streamerIdentity: tile.identity,
                  streamerName: tile.name,
                  active: tile.screenSharing,
                });
              })
              .catch((err) => showToast(String(err)));
          }}
          onRefreshDevices={refreshMediaDevices}
          onSelectInputDevice={(id) => {
            updatePrefs({ input_device: id, audio_input: id });
            void mediaRef.current?.switchInputDevice(id).catch(() => {});
          }}
          onSelectOutputDevice={(id) => {
            updatePrefs({ output_device: id, audio_output: id });
            void mediaRef.current?.switchOutputDevice(id).catch(() => {});
          }}
          onSelectVideoDevice={(id) => {
            updatePrefs({ video_device: id });
            void mediaRef.current?.switchVideoDevice(id).catch(() => {});
          }}
          onReconnect={
            mediaState.mode === "channel" && mediaState.accountKey && mediaState.channelId
              ? () => handleJoinVideoChannel(mediaState.accountKey!, mediaState.channelId!, mediaState.title)
              : undefined
          }
          onCloseStage={() => {
            if (mediaStateRef.current.status === "error") {
              handleDisconnectMedia();
            } else {
              setShowMediaStage(false);
            }
          }}
        />
      ) : activeConv && activeAccount ? (
        <ChatView
          conversation={activeConv}
          currentUserId={activeAccount.payload.user_id}
          currentUsername={activeAccount.payload.username}
          messages={activeMessages}
          historyMeta={activeHistoryMeta}
          customEmojis={customEmojisByAcc.get(activeConv.accountKey) ?? new Map()}
          previewUrls={previewUrls}
          avatarUrls={avatarUrls}
          p2pStates={p2pStates}
          slashCommands={slashCommands}
          mentionMembers={mentionMembers}
          hasBots={botNames.length > 0}
          botNames={botNames}
          missingHistoricalKeysNotice={Boolean(activeAccount.missingHistoricalKeysNotice)}
          retentionMode={activeRetention}
          supportsDeleteOnDelivery={Boolean(managerRef.current?.supportsDeleteOnDelivery(activeConv.accountKey))}
          contactVerified={activeContactVerified}
          inspectorOpen={inspectorOpen}
          sidebarOpen={sidebarOpen}
          uploadingAttachment={uploadingAttachment}
          anyModalOpen={Boolean(
            showOnboarding ||
              showSettings ||
              showAdmin ||
              showGroupDm ||
              showMetaContact ||
              showPollModal ||
              showArchiveModal ||
              lightbox ||
              fpModal ||
              incomingCall,
          )}
          canEditMessages={!managerRef.current?.shouldSendDeniableDm(activeConv.accountKey, activeConv.channelId)}
          focusMessageId={focusMessageId}
          onFocusMessageHandled={() => setFocusMessageId(null)}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleInspector={() => {
            const next = !inspectorOpen;
            setInspectorOpen(next);
            updatePrefs({ show_inspector: next });
          }}
          onChangeRetention={(mode) => {
            const dm = activeAccount.dms.find((d) => d.channel_id === activeConv.channelId);
            if (!dm) return;
            const apiMode = mode === "after_delivery" ? "delete_on_delivery" : mode;
            void managerRef.current
              ?.setDmRetention(activeConv.accountKey, dm.dm_id, apiMode, mode === "disappearing" ? 3600 : null)
              .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
          }}
          onSend={async (text, replyToId) => {
            try {
              await handleSendTo(activeConv.accountKey, activeConv.channelId, text, replyToId);
            } catch (err) {
              showToast(err instanceof Error ? err.message : String(err));
              throw err;
            }
          }}
          onEdit={handleEdit}
          onDelete={handleDelete}
          onLoadOlder={handleLoadOlder}
          onAttachFile={handleAttachFile}
          onAttachDroppedToken={handleAttachDroppedToken}
          onDownloadAttachment={async (meta) => {
            try {
              await attachmentCacheRef.current.downloadAndSave(activeAccount, activeConv.channelId, meta);
            } catch (err) {
              showToast(err instanceof Error ? err.message : String(err));
            }
          }}
          onRequestPreview={handleRequestPreview}
          onOpenLightbox={(src, meta) => setLightbox({ src, meta })}
          onVotePoll={handleVotePoll}
          onClosePoll={handleClosePoll}
          onReact={handleReact}
          onAcceptP2p={(transferId) => {
            void p2pRef.current?.acceptOffer(transferId).catch((err) => {
              showToast(err instanceof Error ? err.message : String(err));
            });
          }}
          onCancelP2p={(transferId) => p2pRef.current?.cancel(transferId)}
          onOpenPollModal={() => setShowPollModal(true)}
          onCreateQuickPoll={async (question, options) => {
            try {
              await createEncryptedPoll(activeAccount, activeConv.channelId, question, options, false);
              showToast(`Created poll: ${question}`);
            } catch (err) {
              showToast(err instanceof Error ? err.message : String(err));
            }
          }}
          onChangeStatus={(status) => {
            updatePrefs({ global_presence: status });
            void managerRef.current?.setGlobalPresence(status, prefsRef.current.sync_global_presence);
          }}
          onChangeTheme={(preset) => updatePrefs({ theme_preset: preset })}
          onOpenSettings={() => setShowSettings(true)}
          onShowToast={showToast}
          onOpenArchiveModal={() => setShowArchiveModal(true)}
          onOpenFingerprint={() => {
            if (!activeConv.peerUserId) {
              void openServerFingerprint(activeConv.accountKey);
              return;
            }
            void openPeerFingerprint(activeConv.accountKey, activeConv.peerUserId, activeConv.title, activeConv.channelId);
          }}
          onManageGroupDm={() => {
            const dm = activeAccount.dms.find((d) => d.channel_id === activeConv.channelId && d.is_group);
            if (!dm) return;
            setManageGroupDm({ accountKey: activeConv.accountKey, dm });
            setShowGroupDm(true);
          }}
          onStartAudioCall={() => {
            if (activeConv.kind === "dm" || activeConv.kind === "group_dm") {
              handleStartDmCall(activeConv.accountKey, activeConv.channelId, activeConv.title, "audio");
            }
          }}
          onStartVideoCall={() => {
            if (activeConv.kind === "channel") {
              handleJoinVideoChannel(activeConv.accountKey, activeConv.channelId, activeConv.title);
            } else {
              handleStartDmCall(activeConv.accountKey, activeConv.channelId, activeConv.title, "video");
            }
          }}
          onPopout={() => {
            void invoke("open_popout_window", {
              popoutId: `chat-${shortPopoutHash([activeConv.accountKey, activeConv.channelId])}`,
              title: sanitizeSingleLineText(activeConv.title) || "Chat",
              accountKey: activeConv.accountKey,
              channelId: activeConv.channelId,
              kind: activeConv.kind,
            }).catch((err) => showToast(String(err)));
          }}
        />
      ) : (
        <section className="chat-pane">
          <div className="empty-state">
            <IconFlame size={40} />
            <h2 style={{ margin: 0 }}>Welcome to Campfire Desktop</h2>
            <p className="muted" style={{ margin: 0, maxWidth: "420px" }}>
              Select a server channel or direct message to start chatting with post-quantum end-to-end encryption.
            </p>
            {accounts.length === 0 && (
              <button type="button" className="btn primary" onClick={() => setShowOnboarding(true)}>
                Add Server / Account
              </button>
            )}
          </div>
        </section>
      )}

      <InspectorDrawer
        open={inspectorOpen}
        activeTab={inspectorTab}
        conversation={activeConv}
        account={activeAccount}
        members={members}
        remoteActivities={remoteActivities}
        traces={traces}
        searchHits={searchHits}
        searchScope={searchScope}
        onChangeTab={setInspectorTab}
        onChangeSearchScope={setSearchScope}
        onRunSearch={async (query) => {
          if (!query.trim()) {
            setSearchHits([]);
            return;
          }
          const opts =
            searchScope === "channel" && activeConv
              ? { accountKey: activeConv.accountKey, channelId: activeConv.channelId }
              : searchScope === "server" && activeAccount
                ? { accountKey: activeAccount.accountKey }
                : undefined;
          setSearchHits(await storeSearchMessages(query.trim(), 50, opts));
        }}
        onSelectSearchHit={(hit) => {
          const acc = accounts.find((a) => a.accountKey === hit.account_key);
          if (!acc) return;
          const dm = acc.dms.find((d) => d.channel_id === hit.channel_id);
          const ch = acc.channels.find((c) => c.id === hit.channel_id);
          setActiveConv({
            accountKey: hit.account_key,
            channelId: hit.channel_id,
            kind: dm ? (dm.is_group ? "group_dm" : "dm") : "channel",
            title: dm ? dm.peer_display_name || dm.peer_handle || hit.author_name : ch?.name || hit.author_name,
            serverName: acc.payload.server_name,
            peerUserId: dm?.peer_id ?? undefined,
            peerHandle: dm?.peer_handle ?? undefined,
            channelKind: ch?.type,
            isArchived: Boolean(ch?.is_archived),
          });
          setFocusMessageId(hit.message_id);
        }}
        onPostNoteTrace={async (text) => {
          if (!activeAccount || !activeConv) return;
          await postNoteTrace(activeAccount, activeConv.channelId, text);
          setTraces(await fetchDecryptedTraces(activeAccount, activeConv.channelId));
        }}
        onPostImageTrace={async (file) => {
          if (!activeAccount || !activeConv) return;
          const bytes = new Uint8Array(await file.arrayBuffer());
          await postBlobTrace(activeAccount, activeConv.channelId, "image", file.name, bytes, file.type || "image/png");
          setTraces(await fetchDecryptedTraces(activeAccount, activeConv.channelId));
        }}
        onPostAudioTrace={async (bytes, mime) => {
          if (!activeAccount || !activeConv) return;
          await postBlobTrace(activeAccount, activeConv.channelId, "audio", "Audio postcard", bytes, mime);
          setTraces(await fetchDecryptedTraces(activeAccount, activeConv.channelId));
        }}
        onDeleteTrace={async (traceId) => {
          if (!activeAccount || !activeConv) return;
          await activeAccount.client.deleteChannelTrace(activeConv.channelId, traceId);
          setTraces((prev) => prev.filter((t) => t.id !== traceId));
        }}
        onOpenDmWithMember={(userId, name) => {
          if (!activeAccount) return;
          handleStartDm(activeAccount.accountKey, userId, name);
        }}
        onVerifyMember={(userId, name) => {
          if (!activeAccount) return;
          void openPeerFingerprint(activeAccount.accountKey, userId, name, activeConv?.channelId);
        }}
      />

      {showOnboarding && managerRef.current && (
        <OnboardingModal
          manager={managerRef.current}
          canClose={accounts.length > 0}
          onSuccess={(msg) => {
            setShowOnboarding(false);
            const list = managerRef.current?.getAccounts() ?? [];
            setAccounts(list);
            if (list.length > 0) setActiveView(list[list.length - 1].accountKey);
            showToast(msg);
          }}
          onClose={() => setShowOnboarding(false)}
        />
      )}

      {!showMediaStage &&
        (mediaState.status === "connecting" ||
          mediaState.status === "connected" ||
          mediaState.status === "reconnecting") && (
        <VoiceDock
          className="mobile-floating-voice-dock"
          media={mediaState}
          onFocusStage={() => setShowMediaStage(true)}
          onToggleMic={handleToggleMediaMic}
          onToggleDeafen={handleToggleMediaDeafen}
          onToggleCam={handleToggleMediaCam}
          onToggleScreenShare={handleToggleMediaScreenShare}
          onDisconnect={handleDisconnectMedia}
        />
      )}

      <AppModals
        prefs={prefs}
        prefsRef={prefsRef}
        customThemes={customThemes}
        setCustomThemes={setCustomThemes}
        updatePrefs={updatePrefs}
        accounts={accounts}
        setAccounts={setAccounts}
        activeAccount={activeAccount}
        sidebarAccount={sidebarAccount}
        activeConv={activeConv}
        setActiveConv={setActiveConv}
        activeConvRef={activeConvRef}
        setActiveView={setActiveView}
        userRole={userRole}
        mediaDevices={mediaDevices}
        hotkeyStatus={hotkeyStatus}
        refreshMediaDevices={refreshMediaDevices}
        managerRef={managerRef}
        mediaRef={mediaRef}
        mediaStateRef={mediaStateRef}
        steamRef={steamRef}
        attachmentCacheRef={attachmentCacheRef}
        avatarCacheRef={avatarCacheRef}
        emojiCacheRef={emojiCacheRef}
        serverIconsRef={serverIconsRef}
        activeStreamPopoutsRef={activeStreamPopoutsRef}
        lockedCleanlyRef={lockedCleanlyRef}
        setStreamPopoutIdentities={setStreamPopoutIdentities}
        setServerIcons={setServerIcons}
        setMessagesByConv={setMessagesByConv}
        setHistoryMetaByConv={setHistoryMetaByConv}
        setPreviewUrls={setPreviewUrls}
        setAvatarUrls={setAvatarUrls}
        avatarUrls={avatarUrls}
        setCustomEmojisByAcc={setCustomEmojisByAcc}
        setMetaContacts={setMetaContacts}
        setTraces={setTraces}
        setSearchHits={setSearchHits}
        setMembers={setMembers}
        setRemoteActivities={setRemoteActivities}
        setShowMediaStage={setShowMediaStage}
        setMediaState={setMediaState}
        setKeystore={setKeystore}
        showSettings={showSettings}
        setShowSettings={setShowSettings}
        showAdmin={showAdmin}
        setShowAdmin={setShowAdmin}
        showOnboarding={showOnboarding}
        setShowOnboarding={setShowOnboarding}
        showGroupDm={showGroupDm}
        setShowGroupDm={setShowGroupDm}
        manageGroupDm={manageGroupDm}
        setManageGroupDm={setManageGroupDm}
        showMetaContact={showMetaContact}
        setShowMetaContact={setShowMetaContact}
        showPollModal={showPollModal}
        setShowPollModal={setShowPollModal}
        showArchiveModal={showArchiveModal}
        setShowArchiveModal={setShowArchiveModal}
        lightbox={lightbox}
        setLightbox={setLightbox}
        fpModal={fpModal}
        setFpModal={setFpModal}
        incomingCall={incomingCall}
        setIncomingCall={setIncomingCall}
        handleAcceptIncomingCall={handleAcceptIncomingCall}
        handleDeclineIncomingCall={handleDeclineIncomingCall}
        handleAccountDeleted={handleAccountDeleted}
        openServerFingerprint={openServerFingerprint}
        refreshServerIcon={refreshServerIcon}
        reloadMessagesFromServer={reloadMessagesFromServer}
        queuePopoutSync={queuePopoutSync}
        clearPeerVerified={clearPeerVerified}
        showToast={showToast}
      />

      {toast && (
        <div className="toast-bar" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
