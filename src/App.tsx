import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  hexEncode,
  PortableTofuMismatchError,
  type DmThread,
  type HearthStatus,
  type PresenceStatus,
} from "@campfire/sdk/browser";
import { AccountManager, type AccountRuntimeState } from "./services/accountManager";
import { uploadArchiveMessages, type ArchiveImportProgress, type ArchiveParseResult } from "./services/archiveImporter";
import { AvatarCache } from "./services/avatarCache";
import {
  addEncryptedReaction,
  createEncryptedPoll,
  fetchChannelCommands,
  fetchDecryptedTraces,
  fetchHearthStatus,
  postBlobTrace,
  postNoteTrace,
  toggleHearthSpark,
} from "./services/desktopFeatures";
import { EmojiCache } from "./services/emojiCache";
import { AttachmentCache, isAllowedImageMagic, isSafeImageHeader } from "./services/fileTransfer";
import { HotkeyService, type HotkeyStatus } from "./services/hotkeyService";
import {
  LiveKitJsMediaTransport,
  setActiveAudioProcessingPrefs,
  type MediaDeviceListDto,
} from "./services/mediaTransport";
import {
  clearLegacyAudioProcessingLocalStorage,
  readAudioProcessingPrefs,
} from "./components/settings/settingsHelpers";
import { maybeNotify } from "./services/notifications";
import { P2pTransferManager } from "./services/p2pTransfer";
import { playCue } from "./services/sounds";
import { SteamPresenceService } from "./services/steamPresence";
import {
  storeDeleteCachedMessage,
  storeListMessages,
  storeListMetaContacts,
  storeLoadPreferences,
  storeLock,
  storeSavePreferences,
  storeSearchMessages,
  storeSetupPassphrase,
  storeStatus,
  storeUnlockPassphrase,
  storeUpsertMetaContact,
  storeUpsertMessages,
} from "./sdk/storeClient";
import {
  THEME_SYNC_CHANNEL,
  applyThemeToDocument,
  clearLegacyThemeLocalStorage,
  loadThemeState,
  saveThemeState,
  validateCustomTheme,
  watchSystemTheme,
  type CustomThemeEntry,
} from "./themes";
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
  type KeystoreStatus,
  type MediaState,
  type MessageBodyData,
  type MetaContact,
  type PollView,
  type RemoteActivity,
  type RetentionMode,
  type SearchHit,
  type SlashCommandItem,
} from "./types";
import { AdminModal } from "./components/AdminModal";
import { ArchiveImportModal } from "./components/ArchiveImportModal";
import { ChannelSidebar } from "./components/ChannelSidebar";
import { ChatView, type P2pOfferState } from "./components/ChatView";
import { FingerprintModal, formatSafetyCode } from "./components/FingerprintModal";
import { friendlySettingsError } from "./components/settings/settingsHelpers";
import { GroupDmModal } from "./components/GroupDmModal";
import { ImageLightbox } from "./components/ImageLightbox";
import { IncomingCallModal } from "./components/IncomingCallModal";
import { InspectorDrawer } from "./components/InspectorDrawer";
import { MediaStage } from "./components/MediaStage";
import { MetaContactModal } from "./components/MetaContactModal";
import { OnboardingModal } from "./components/OnboardingModal";
import { PollModal } from "./components/PollModal";
import { ServerRail } from "./components/ServerRail";
import { SettingsModal } from "./components/SettingsModal";
import { UnlockScreen } from "./components/UnlockScreen";
import { VoiceDock } from "./components/VoiceDock";
import { IconFlame } from "./components/Icons";
import { sanitizeSingleLineText, sanitizeUntrustedText } from "./utils/chatFormat";

function convKey(accountKey: string, channelId: string): string {
  return `${accountKey}::${channelId}`;
}

function peerKey(accountKey: string, userId: string): string {
  return `${accountKey}::${userId}`;
}

function normId(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase();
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
      return "Global Hotkeys";
    case "macos-cgeventtap":
      return "Global Hotkeys";
    default:
      return "Hotkeys Active";
  }
}

function emitPopoutSync(accountKey: string, channelId: string, messages: CachedMessage[]): void {
  void invoke("popout_emit_sync", {
    accountKey,
    channelId,
    payload: { accountKey, channelId, messages },
  }).catch(() => {});
}

function emitStreamPopoutSync(payload: {
  accountKey: string;
  channelId: string;
  streamerIdentity?: string | null;
  streamerName?: string | null;
  active: boolean;
  frameDataUrl?: string | null;
}): void {
  void invoke("popout_emit_stream_sync", {
    accountKey: payload.accountKey,
    channelId: payload.channelId,
    streamerIdentity: payload.streamerIdentity ?? null,
    streamerName: payload.streamerName ? sanitizeSingleLineText(payload.streamerName) : null,
    active: payload.active,
    frameDataUrl: payload.frameDataUrl ?? null,
  }).catch(() => {});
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
  const inflightPreviewsRef = useRef<Set<string>>(new Set());
  const failedPreviewsRef = useRef<Set<string>>(new Set());
  const activeConvRef = useRef<ConversationRef | null>(null);
  const mediaStateRef = useRef<MediaState>({ ...INITIAL_MEDIA_STATE });
  const incomingCallRef = useRef<IncomingCallInfo | null>(null);
  const messagesByConvRef = useRef<Map<string, CachedMessage[]>>(new Map());
  const reloadMessagesRef = useRef<((ak: string, cid: string) => Promise<void>) | null>(null);
  const pendingPopoutSyncRef = useRef<Set<string>>(new Set());
  const activeStreamPopoutsRef = useRef<Map<string, { accountKey: string; channelId: string; identity: string; name: string }>>(new Map());
  const lockedCleanlyRef = useRef(false);
  const [streamPopoutIdentities, setStreamPopoutIdentities] = useState<string[]>([]);

  const [keystore, setKeystore] = useState<KeystoreStatus | null>(null);
  const [prefs, setPrefs] = useState<DesktopPreferences>({ ...DEFAULT_PREFERENCES });
  const [customThemes, setCustomThemes] = useState<Record<string, CustomThemeEntry>>({});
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
  const [members, setMembers] = useState<Array<{ userId: string; name: string; role: string; presence: string }>>([]);
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searchScope, setSearchScope] = useState<"channel" | "server" | "all">("channel");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("members");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [p2pStates, setP2pStates] = useState<Map<string, P2pOfferState>>(new Map());
  const [mediaState, setMediaState] = useState<MediaState>({ ...INITIAL_MEDIA_STATE });
  const [showMediaStage, setShowMediaStage] = useState(false);
  const [mediaDevices, setMediaDevices] = useState<MediaDeviceListDto>({
    audioInputs: [],
    audioOutputs: [],
    videoInputs: [],
  });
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

  // Modals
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
  const [fpModal, setFpModal] = useState<{
    kind?: "peer" | "server";
    serverUrl?: string;
    peerName: string;
    fingerprint: string;
    rawFingerprint?: string;
    oldFingerprint?: string;
    isKeyChange?: boolean;
    alreadyVerified?: boolean;
    accountKey?: string;
    userId?: string;
    deviceId?: string;
  } | null>(null);

  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);

  useEffect(() => {
    activeConvRef.current = activeConv;
    managerRef.current?.setActiveConversation(
      activeConv ? { accountKey: activeConv.accountKey, channelId: activeConv.channelId } : null,
    );
  }, [activeConv]);

  const queuePopoutSync = useCallback((accountKey: string, channelId: string) => {
    pendingPopoutSyncRef.current.add(convKey(accountKey, channelId));
  }, []);

  useEffect(() => {
    messagesByConvRef.current = messagesByConv;
    if (pendingPopoutSyncRef.current.size === 0) return;
    const keys = [...pendingPopoutSyncRef.current];
    pendingPopoutSyncRef.current.clear();
    for (const k of keys) {
      const sep = k.indexOf("::");
      if (sep <= 0) continue;
      const ak = k.slice(0, sep);
      const cid = k.slice(sep + 2);
      emitPopoutSync(ak, cid, messagesByConv.get(k) ?? []);
    }
  }, [messagesByConv]);

  useEffect(() => {
    const prev = mediaStateRef.current;
    mediaStateRef.current = mediaState;

    const tracked = activeStreamPopoutsRef.current;
    if (tracked.size > 0) {
      for (const [key, entry] of [...tracked.entries()]) {
        const sameRoom =
          mediaState.status === "connected" &&
          mediaState.accountKey === entry.accountKey &&
          mediaState.channelId === entry.channelId;
        const tile = sameRoom
          ? mediaState.participants.find((p) => p.identity === entry.identity)
          : undefined;
        const stillSharing = Boolean(sameRoom && tile?.screenSharing);
        if (!stillSharing) {
          emitStreamPopoutSync({
            accountKey: entry.accountKey,
            channelId: entry.channelId,
            streamerIdentity: entry.identity,
            streamerName: entry.name,
            active: false,
          });
          tracked.delete(key);
          setStreamPopoutIdentities([...tracked.values()].map((e) => e.identity));
        }
      }
    }

    // If transitioning from connected to idle/error, ensure any stream pop-out is notified.
    if (
      prev.status === "connected" &&
      mediaState.status !== "connected" &&
      prev.accountKey &&
      prev.channelId
    ) {
      emitStreamPopoutSync({
        accountKey: prev.accountKey,
        channelId: prev.channelId,
        active: false,
      });
    }
  }, [mediaState]);

  useEffect(() => {
    incomingCallRef.current = incomingCall;
  }, [incomingCall]);

  // Keep HotkeyService & SteamPresenceService synchronized with user preferences.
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
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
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
      for (const url of serverIconsRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      serverIconsRef.current.clear();
    };
  }, []);

  const updatePrefs = useCallback((patch: Partial<DesktopPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      prefsRef.current = next;
      void storeSavePreferences(next).catch(() => {});
      return next;
    });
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

  // Load initial theme state immediately so unlock screen matches user preference.
  useEffect(() => {
    const saved = loadThemeState();
    setCustomThemes(saved.customThemes);
    setPrefs((p) => ({ ...p, theme_preset: saved.preset, ui_scale: saved.uiScale }));
    applyThemeToDocument(saved.preset, { customThemes: saved.customThemes, uiScale: saved.uiScale });
  }, []);

  // Apply theme, broadcast to pop-outs, respond to theme_request, & live system auto-follow.
  useEffect(() => {
    applyThemeToDocument(prefs.theme_preset, {
      customThemes,
      uiScale: prefs.ui_scale,
    });
    saveThemeState({
      preset: prefs.theme_preset,
      uiScale: prefs.ui_scale,
      customThemes,
    });
    setActiveAudioProcessingPrefs(prefs.audio_processing);
    let themeBc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      themeBc = new BroadcastChannel(THEME_SYNC_CHANNEL);
      themeBc.onmessage = (ev: MessageEvent<{ type?: string }>) => {
        if (ev.data?.type === "theme_request") {
          themeBc?.postMessage({
            type: "theme_update",
            preset: prefs.theme_preset,
            uiScale: prefs.ui_scale,
            customThemes,
          });
        }
      };
    }
    const stopSys =
      prefs.theme_preset === "system"
        ? watchSystemTheme((prefersLight) => {
            applyThemeToDocument("system", {
              customThemes,
              uiScale: prefs.ui_scale,
              prefersLight,
            });
          })
        : undefined;
    return () => {
      stopSys?.();
      themeBc?.close();
    };
  }, [prefs.theme_preset, prefs.ui_scale, prefs.audio_processing, customThemes]);

  // Check keystore status on boot (fail-closed on error).
  useEffect(() => {
    void storeStatus()
      .then((st) => setKeystore(st))
      .catch((err) => {
        setKeystore({
          initialized: true,
          unlocked: false,
          mode: "os_keyring",
          keyring_available: false,
          auto_unlock_error: err instanceof Error ? err.message : "Failed to access encrypted keystore.",
          account_count: 0,
        });
      });
  }, []);

  // Sync system tray minimize/close behavior with user preferences.
  useEffect(() => {
    if (!keystore?.unlocked) return;
    void invoke("tray_set_behavior", {
      minimizeToTray: prefs.minimize_to_tray,
      closeToTray: prefs.close_to_tray,
    }).catch(() => {});
  }, [keystore?.unlocked, prefs.minimize_to_tray, prefs.close_to_tray]);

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

  const handleSendTo = useCallback(
    async (
      accountKey: string,
      channelId: string,
      text: string,
      replyToId?: string | null,
      attachments?: AttachmentMeta[],
    ) => {
      const manager = managerRef.current;
      const acc = manager?.getAccount(accountKey);
      if (!manager || !acc) throw new Error("Account is not connected.");
      const { epoch } = await manager.ensureChannelCek(accountKey, channelId);
      const deniable = manager.shouldSendDeniableDm(accountKey, channelId);
      const sent = await acc.client.sendMessage(channelId, text, {
        epoch,
        replyToId: replyToId ?? undefined,
        deniable,
        attachments:
          attachments && attachments.length > 0
            ? attachments.map((a) => ({ ...a } as unknown as Record<string, unknown>))
            : undefined,
      });
      if (deniable || manager.hasActiveDmRatchet(accountKey, channelId)) {
        await manager.persistAccount(accountKey);
      }
      const bodyData: MessageBodyData = {
        body: text,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      };
      const cached: CachedMessage = {
        account_key: accountKey,
        channel_id: channelId,
        message_id: String(sent.id ?? crypto.randomUUID()),
        author_id: acc.payload.user_id,
        author_name: acc.payload.display_name,
        epoch,
        created_at: String(sent.created_at ?? new Date().toISOString()),
        edited_at: null,
        reply_to_id: replyToId ?? null,
        message_type: "default",
        body_json: JSON.stringify(bodyData),
        search_text: text,
        verified: true,
      };
      await storeUpsertMessages([cached]);
      const k = convKey(accountKey, channelId);
      queuePopoutSync(accountKey, channelId);
      setMessagesByConv((prev) => {
        const next = new Map(prev);
        const list = [...(next.get(k) ?? []), cached];
        next.set(k, list);
        return next;
      });
    },
    [queuePopoutSync],
  );

  // Initialize AccountManager & listeners once keystore is unlocked.
  useEffect(() => {
    if (!keystore?.unlocked) return;
    let cancelled = false;
    const manager = new AccountManager();
    managerRef.current = manager;
    const p2p = new P2pTransferManager();
    p2pRef.current = p2p;
    const media = new LiveKitJsMediaTransport();
    mediaRef.current = media;
    const unsubMedia = media.onStateChange((next) => {
      setMediaState(next);
      if (next.status === "idle") {
        setShowMediaStage(false);
      }
    });

    const hotkey = new HotkeyService({
      onPttMicChange: (enabled, pressed) => {
        setMediaState((cur) => ({ ...cur, pttPressed: pressed }));
        if (mediaRef.current?.getState().status === "connected") {
          void mediaRef.current.setMicEnabled(enabled).catch(() => {});
        }
      },
      onMuteToggle: () => {
        const cur = mediaRef.current?.getState();
        if (cur && cur.status === "connected") {
          void mediaRef.current?.setMicEnabled(!cur.micEnabled).catch(() => {});
        }
      },
      onStatusChange: setHotkeyStatus,
    });
    hotkeyRef.current = hotkey;
    void hotkey.refreshStatus();

    const steam = new SteamPresenceService({
      getAccounts: () =>
        manager.getAccounts().map((a) => ({
          accountKey: a.accountKey,
          serverUrl: a.payload.server_url,
          connected: a.connection === "connected",
        })),
      sendActivity: (ak, act, wireVis) => manager.sendActivity(ak, act, wireVis),
      clearActivity: (ak) => {
        manager.clearActivity(ak);
      },
    });
    steamRef.current = steam;

    const unsubP2p = p2p.onChange((list) => {
      setP2pStates(() => {
        const next = new Map<string, P2pOfferState>();
        for (const progress of list) {
          next.set(progress.transferId, {
            transferId: progress.transferId,
            filename: progress.filename,
            sizeBytes: progress.bytesTotal,
            status:
              progress.status === "done"
                ? "done"
                : progress.status === "error" || progress.status === "cancelled"
                  ? "error"
                  : progress.status === "negotiating"
                    ? progress.direction === "receive"
                      ? "incoming"
                      : "offering"
                    : "transferring",
            progressPct:
              progress.bytesTotal > 0
                ? Math.round((progress.bytesDone / progress.bytesTotal) * 100)
                : 0,
            error: progress.error,
          });
        }
        return next;
      });
    });

    const unsubOffer = p2p.onIncomingOffer((offer) => {
      const acc = manager.getAccount(offer.accountKey);
      const dm = acc?.dms.find((d) => d.dm_id.toLowerCase() === offer.dmId.toLowerCase() || d.channel_id.toLowerCase() === offer.dmId.toLowerCase());
      const channelId = dm?.channel_id ?? offer.dmId;
      const k = convKey(offer.accountKey, channelId);
      const offerMsg: CachedMessage = {
        account_key: offer.accountKey,
        channel_id: channelId,
        message_id: `p2p-${offer.transferId}`,
        author_id: offer.senderUserId,
        author_name: offer.senderName,
        epoch: offer.epoch,
        created_at: new Date().toISOString(),
        edited_at: null,
        reply_to_id: null,
        message_type: "default",
        body_json: JSON.stringify({
          body: "",
          p2p_offer: {
            transfer_id: offer.transferId,
            filename: offer.filename,
            size_bytes: offer.sizeBytes,
          },
        } satisfies MessageBodyData),
        search_text: offer.filename,
        verified: true,
      };
      setMessagesByConv((prev) => {
        const next = new Map(prev);
        const list = [...(next.get(k) ?? [])];
        if (!list.some((m) => m.message_id === offerMsg.message_id)) {
          list.push(offerMsg);
        }
        next.set(k, list);
        return next;
      });
      showToast(`Incoming file from ${offer.senderName}: ${offer.filename}`);
    });

    const refreshList = () => {
      setAccounts(manager.getAccounts());
      const unread = manager.getTotalUnreadCount();
      void invoke("tray_set_unread_badge", { count: unread }).catch(() => {});
    };

    const unsub = manager.onEvent((ev) => {
      const refreshAvatar = (accountKey: string, userId: string) => {
        const acc = manager.getAccount(accountKey);
        if (!acc || !userId) return;
        const avKey = `${accountKey}::${userId}`;
        avatarCacheRef.current.invalidate(accountKey, userId);
        void avatarCacheRef.current.fetchAvatar(accountKey, acc.client, userId).then((url) => {
          if (cancelled) return;
          setAvatarUrls((prev) => {
            const next = new Map(prev);
            if (url) next.set(avKey, url);
            else next.delete(avKey);
            return next;
          });
        });
      };

      if (ev.type === "accounts_changed") {
        refreshList();
      } else if (ev.type === "session_ready") {
        refreshList();
        const acc = manager.getAccount(ev.accountKey);
        if (acc) {
          const curConv = activeConvRef.current;
          const emojiCid = curConv?.accountKey === ev.accountKey ? curConv.channelId : acc.channels[0]?.id;
          void emojiCacheRef.current
            .refreshServerEmojis(ev.accountKey, acc.client, emojiCid)
            .then((map) => setCustomEmojisByAcc((prev) => new Map(prev).set(ev.accountKey, map)));
          refreshServerIcon(ev.accountKey, acc);
          refreshAvatar(ev.accountKey, acc.payload.user_id);
          if (curConv?.accountKey === ev.accountKey) {
            void reloadMessagesRef.current?.(curConv.accountKey, curConv.channelId).catch(() => {});
          }
        }
      } else if (ev.type === "cek_updated") {
        const ms = mediaStateRef.current;
        const acc = manager.getAccount(ev.accountKey);
        if (
          acc &&
          (ms.status === "connected" || ms.status === "reconnecting") &&
          ms.accountKey === ev.accountKey &&
          ms.channelId === ev.channelId
        ) {
          const latest = acc.client.getLatestChannelCek(ev.channelId);
          if (latest) {
            void acc.client.crypto
              .deriveMek(latest.cek, ev.channelId, latest.epoch)
              .then((newMek) => mediaRef.current?.updateSFrameKey(newMek))
              .catch(() => {});
          }
        }
      } else if (ev.type === "avatar_updated") {
        if (ev.userId) refreshAvatar(ev.accountKey, ev.userId);
      } else if (ev.type === "emoji_updated") {
        const acc = manager.getAccount(ev.accountKey);
        if (acc) {
          const curConv = activeConvRef.current;
          const emojiCid = curConv?.accountKey === ev.accountKey ? curConv.channelId : acc.channels[0]?.id;
          void emojiCacheRef.current
            .refreshServerEmojis(ev.accountKey, acc.client, emojiCid)
            .then((map) => setCustomEmojisByAcc((prev) => new Map(prev).set(ev.accountKey, map)));
        }
      } else if (ev.type === "friend_request") {
        playCue(prefsRef.current, "message");
        void maybeNotify(
          prefsRef.current,
          "friend_request",
          "Friend Request",
          `${ev.fromHandle} sent you a friend request.`,
        );
      } else if (ev.type === "presence_change") {
        if (ev.previous !== ev.next) {
          if (ev.next === "online" && ev.previous === "offline") {
            playCue(prefsRef.current, "buddy_online");
          } else if (ev.next === "offline" && ev.previous && ev.previous !== "offline") {
            playCue(prefsRef.current, "buddy_offline");
          }
        }
      } else if (ev.type === "message") {
        const k = convKey(ev.accountKey, ev.channelId);
        queuePopoutSync(ev.accountKey, ev.channelId);
        setMessagesByConv((prev) => {
          const next = new Map(prev);
          const list = [...(next.get(k) ?? [])];
          const idx = list.findIndex((m) => m.message_id === ev.cached.message_id);
          if (idx >= 0) list[idx] = ev.cached;
          else list.push(ev.cached);
          next.set(k, list);
          return next;
        });
        const acc = manager.getAccount(ev.accountKey);
        if (acc && ev.cached.author_id !== acc.payload.user_id) {
          const cur = activeConvRef.current;
          const isFocusedActive =
            Boolean(cur && cur.accountKey === ev.accountKey && cur.channelId === ev.channelId) &&
            (typeof document === "undefined" || (document.hasFocus() && !document.hidden));
          const dm = acc.dms.find((d) => d.channel_id === ev.channelId);
          const rs = acc.readStates.get(ev.channelId);
          const isMuted = Boolean(dm?.muted ?? rs?.muted);
          if (isFocusedActive) {
            void manager.markConversationRead(ev.accountKey, ev.channelId, ev.cached.message_id);
          } else if (!isMuted) {
            const bodyLower = (ev.cached.search_text || "").toLowerCase();
            const uname = acc.payload.username.toLowerCase();
            const dname = acc.payload.display_name.toLowerCase();
            const isMention = Boolean(
              (uname && bodyLower.includes(`@${uname}`)) ||
                (dname && bodyLower.includes(`@${dname}`)),
            );
            playCue(prefsRef.current, "message");
            if (dm) {
              void maybeNotify(prefsRef.current, "dm", ev.cached.author_name, ev.cached.search_text);
            } else if (isMention) {
              void maybeNotify(prefsRef.current, "mention", ev.cached.author_name, ev.cached.search_text);
            } else {
              void maybeNotify(prefsRef.current, "channel", ev.cached.author_name, ev.cached.search_text);
            }
          }
        }
      } else if (ev.type === "message_deleted") {
        const k = convKey(ev.accountKey, ev.channelId);
        void storeDeleteCachedMessage(ev.accountKey, ev.channelId, ev.messageId).catch(() => {});
        queuePopoutSync(ev.accountKey, ev.channelId);
        setMessagesByConv((prev) => {
          const next = new Map(prev);
          const list = (next.get(k) ?? []).filter((m) => m.message_id !== ev.messageId);
          next.set(k, list);
          return next;
        });
      } else if (ev.type === "activity_updated") {
        const pk = peerKey(ev.accountKey, ev.userId);
        setRemoteActivities((prev) => {
          const next = new Map(prev);
          if (ev.activity) next.set(pk, ev.activity);
          else next.delete(pk);
          return next;
        });
      } else if (ev.type === "dm_call") {
        const acc = manager.getAccount(ev.accountKey);
        const etype = String(ev.payload.event_type ?? "");
        const callId = String(ev.payload.call_id ?? "");
        const callIdNorm = normId(callId);
        const dmId = String(ev.payload.dm_id ?? "");
        const initiatorId = String(ev.payload.initiator_id ?? "");
        const selfIdNorm = acc ? normId(acc.payload.user_id) : "";
        const inc = incomingCallRef.current;
        const incMatches = Boolean(inc && callIdNorm && normId(inc.callId) === callIdNorm);
        const ms = mediaStateRef.current;
        const activeMatches = Boolean(
          ms.mode === "dm_call" &&
            ms.status !== "idle" &&
            callIdNorm &&
            normId(ms.callId) === callIdNorm,
        );

        if (
          etype === "dm_call_ring" &&
          acc &&
          callId &&
          dmId &&
          normId(initiatorId) !== selfIdNorm
        ) {
          if (inc) return;
          const handle = sanitizeSingleLineText(String(ev.payload.initiator_handle ?? "Caller")) || "Caller";
          const friend = acc.friends.find((f) => normId(f.peer_user_id) === normId(initiatorId));
          setIncomingCall({
            accountKey: ev.accountKey,
            dmId,
            callId,
            callerId: initiatorId,
            callerHandle: handle,
            callerName: friend?.display_name || handle,
            serverName: acc.payload.server_name,
            callType: ev.payload.call_type === "video" ? "video" : "audio",
            isFederated: Boolean(ev.payload.is_federated),
            isGroup: Boolean(ev.payload.is_group),
            hostDomain: typeof ev.payload.host_domain === "string" ? ev.payload.host_domain : undefined,
            hostApiBaseUrl: typeof ev.payload.host_api_base_url === "string" ? ev.payload.host_api_base_url : undefined,
          });
          playCue(prefsRef.current, "ring");
          void maybeNotify(prefsRef.current, "call", friend?.display_name || handle, "Incoming call");
        } else if (etype === "dm_call_accept" && incMatches) {
          setIncomingCall(null);
        } else if ((etype === "dm_call_end" || etype === "dm_call_timeout")) {
          if (incMatches) setIncomingCall(null);
          if (activeMatches) {
            void mediaRef.current?.disconnect().catch(() => {});
            setShowMediaStage(false);
          }
        } else if (etype === "dm_call_decline") {
          const isGroup = Boolean(ev.payload.is_group || inc?.isGroup);
          const actorNorm = normId(ev.payload.actor_id);
          const shouldEnd = !isGroup || Boolean(ev.payload.ended) || (selfIdNorm !== "" && actorNorm === selfIdNorm);
          if (shouldEnd) {
            if (incMatches) setIncomingCall(null);
            if (activeMatches && Boolean(ev.payload.ended)) {
              void mediaRef.current?.disconnect().catch(() => {});
              setShowMediaStage(false);
            }
          }
        }
      } else if (ev.type === "p2p_signal") {
        const acc = manager.getAccount(ev.accountKey);
        if (acc) {
          void p2p.handleIncomingSignal(acc, ev.payload).catch((err) => {
            showToast(err instanceof Error ? err.message : String(err));
          });
        }
      } else if (ev.type === "key_changed") {
        if (ev.userId) {
          clearPeerVerified(ev.accountKey, ev.userId);
        }
        setFpModal({
          peerName: ev.peerName,
          fingerprint: formatSafetyCode(ev.newFp),
          rawFingerprint: ev.newFp,
          oldFingerprint: formatSafetyCode(ev.oldFp),
          isKeyChange: true,
          accountKey: ev.accountKey,
          userId: ev.userId,
          deviceId: ev.deviceId,
        });
      }
    });

    let unlistenPopoutReady: (() => void) | undefined;
    let unlistenPopoutSend: (() => void) | undefined;
    let unlistenTrayPresence: (() => void) | undefined;

    void listen<{
      accountKey: string;
      channelId: string;
      kind?: string;
      streamerIdentity?: string | null;
    }>("popout-ready-verified", (ev) => {
      if (ev.payload.kind === "stream") {
        const ms = mediaStateRef.current;
        if (ms.accountKey === ev.payload.accountKey && ms.channelId === ev.payload.channelId) {
          const targetId = ev.payload.streamerIdentity ?? null;
          const spot =
            (targetId ? ms.participants.find((p) => p.identity === targetId) : undefined) ??
            (ms.spotlightIdentity
              ? ms.participants.find((p) => p.identity === ms.spotlightIdentity)
              : undefined) ??
            ms.participants.find((p) => p.screenSharing);
          emitStreamPopoutSync({
            accountKey: ms.accountKey,
            channelId: ms.channelId,
            streamerIdentity: targetId ?? spot?.identity ?? null,
            streamerName: spot?.name ?? null,
            active: ms.status === "connected" && Boolean(spot?.screenSharing),
          });
        } else {
          emitStreamPopoutSync({
            accountKey: ev.payload.accountKey,
            channelId: ev.payload.channelId,
            streamerIdentity: ev.payload.streamerIdentity ?? null,
            active: false,
          });
        }
        return;
      }
      const k = convKey(ev.payload.accountKey, ev.payload.channelId);
      emitPopoutSync(ev.payload.accountKey, ev.payload.channelId, messagesByConvRef.current.get(k) ?? []);
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutReady = fn;
    });

    void listen<{ accountKey: string; channelId: string; text: string }>("popout-send-verified", (ev) => {
      void handleSendTo(ev.payload.accountKey, ev.payload.channelId, ev.payload.text).catch((err) => {
        showToast(err instanceof Error ? err.message : String(err));
      });
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutSend = fn;
    });

    void listen<PresenceStatus>("tray-presence", (ev) => {
      void manager.setGlobalPresence(ev.payload, true);
      updatePrefs({ global_presence: ev.payload });
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenTrayPresence = fn;
    });

    void (async () => {
      const rawPrefs = await storeLoadPreferences().catch(() => ({ ...DEFAULT_PREFERENCES }));
      if (cancelled) return;
      // One-time migration of legacy plaintext localStorage themes/audio prefs into encrypted SQLite.
      const legacyTheme = loadThemeState();
      const legacyCustomKeys = Object.keys(legacyTheme.customThemes);
      const nextCustomThemes: Record<string, CustomThemeEntry> = {};
      if (rawPrefs.custom_themes && typeof rawPrefs.custom_themes === "object") {
        for (const [id, entry] of Object.entries(rawPrefs.custom_themes)) {
          const check = validateCustomTheme(entry);
          if (check.ok) {
            nextCustomThemes[id] = { id, slug: check.slug, name: check.name, tokens: check.tokens };
          }
        }
      }
      let migrated = false;
      for (const [id, entry] of Object.entries(legacyTheme.customThemes)) {
        if (!nextCustomThemes[id]) {
          nextCustomThemes[id] = entry;
          migrated = true;
        }
      }
      const serializableCustom: Record<string, { name: string; tokens: Record<string, string> }> = {};
      for (const [id, entry] of Object.entries(nextCustomThemes)) {
        serializableCustom[id] = { name: entry.name, tokens: entry.tokens };
      }
      const nextAudio = rawPrefs.audio_processing ?? readAudioProcessingPrefs();
      const hadLegacyStorage =
        legacyCustomKeys.length > 0 ||
        Boolean(globalThis.localStorage?.getItem("campfire_desktop_theme_preset")) ||
        Boolean(globalThis.localStorage?.getItem("campfire_desktop_ui_scale")) ||
        Boolean(globalThis.localStorage?.getItem("campfire_desktop_audio_processing_v1"));
      const loadedPrefs: DesktopPreferences = {
        ...rawPrefs,
        theme_preset:
          hadLegacyStorage && rawPrefs.theme_preset === DEFAULT_PREFERENCES.theme_preset
            ? legacyTheme.preset
            : rawPrefs.theme_preset,
        ui_scale:
          hadLegacyStorage && rawPrefs.ui_scale === DEFAULT_PREFERENCES.ui_scale
            ? legacyTheme.uiScale
            : rawPrefs.ui_scale,
        custom_themes: serializableCustom,
        audio_processing: nextAudio,
      };
      if (migrated || hadLegacyStorage) {
        await storeSavePreferences(loadedPrefs).catch(() => {});
        clearLegacyThemeLocalStorage();
        clearLegacyAudioProcessingLocalStorage();
      }
      setCustomThemes(nextCustomThemes);
      setActiveAudioProcessingPrefs(loadedPrefs.audio_processing);
      setPrefs(loadedPrefs);
      prefsRef.current = loadedPrefs;
      setInspectorOpen(loadedPrefs.show_inspector);
      const metas = await storeListMetaContacts().catch(() => []);
      if (cancelled) return;
      setMetaContacts(metas);
      await manager.initialize(loadedPrefs.global_presence, loadedPrefs.sync_global_presence);
      if (cancelled) return;
      if (loadedPrefs.start_minimized) {
        void invoke("tray_hide_main").catch(() => {});
      }
      const list = manager.getAccounts();
      setAccounts(list);
      if (list.length === 0) {
        setShowOnboarding(true);
      }
    })();

    return () => {
      cancelled = true;
      unsub();
      unsubP2p();
      unsubOffer();
      unsubMedia();
      unlistenPopoutReady?.();
      unlistenPopoutSend?.();
      unlistenTrayPresence?.();
      for (const entry of activeStreamPopoutsRef.current.values()) {
        emitStreamPopoutSync({
          accountKey: entry.accountKey,
          channelId: entry.channelId,
          streamerIdentity: entry.identity,
          streamerName: entry.name,
          active: false,
        });
      }
      activeStreamPopoutsRef.current.clear();
      setStreamPopoutIdentities([]);
      hotkey.dispose();
      hotkeyRef.current = null;
      // Flush clearActivity() BEFORE manager.dispose() closes WebSockets.
      steam.dispose();
      steamRef.current = null;
      const wasLocked = lockedCleanlyRef.current;
      lockedCleanlyRef.current = false;
      if (!wasLocked) {
        void media.disconnect().catch(() => {});
      }
      mediaRef.current = null;
      p2pRef.current = null;
      attachmentCacheRef.current.dispose();
      avatarCacheRef.current.dispose();
      emojiCacheRef.current.dispose();
      manager.dispose();
      managerRef.current = null;
    };
  }, [keystore?.unlocked, clearPeerVerified, handleSendTo, queuePopoutSync, refreshServerIcon, showToast, updatePrefs]);

  const reloadMessagesFromServer = useCallback(
    async (accountKey: string, channelId: string, before?: { id?: string | null; createdAt?: string | null }) => {
      const manager = managerRef.current;
      const acc = manager?.getAccount(accountKey);
      if (!manager || !acc) return;
      const dm = acc.dms.find((d) => d.channel_id === channelId);
      const ch = acc.channels.find((c) => c.id === channelId);
      const page = await acc.client.listMessagesPage(channelId, {
        limit: 50,
        beforeId: before?.id ?? undefined,
        beforeCreatedAt: before?.createdAt ?? undefined,
        allowDeniable1to1: Boolean(dm && !dm.is_group),
        channelIsArchived: Boolean(ch?.is_archived),
      });
      const mapped: CachedMessage[] = page.messages
        .slice()
        .reverse()
        .map((dec) => {
          const authorName =
            acc.friends.find((f) => f.peer_user_id === dec.author_id)?.display_name ||
            (dec.author_id === acc.payload.user_id ? acc.payload.display_name : dec.author_id.slice(0, 8));
          return {
            account_key: accountKey,
            channel_id: channelId,
            message_id: dec.id,
            author_id: dec.author_id,
            author_name: authorName,
            epoch: dec.epoch,
            created_at: dec.created_at ?? new Date().toISOString(),
            edited_at: dec.edited_at ?? null,
            reply_to_id: dec.reply_to_id ?? null,
            message_type: dec.message_type || "default",
            body_json: JSON.stringify(dec.envelope),
            search_text: typeof dec.envelope.body === "string" ? dec.envelope.body : "",
            verified: dec.signature_valid,
          };
        });
      if (mapped.length > 0) {
        await storeUpsertMessages(mapped);
        if (!before) {
          await manager.ackDmMessagesIfNeeded(
            accountKey,
            channelId,
            mapped.map((m) => m.message_id),
          );
        }
      }
      if (manager.hasActiveDmRatchet(accountKey, channelId)) {
        await manager.persistAccount(accountKey);
      }
      const k = convKey(accountKey, channelId);
      setMessagesByConv((prev) => {
        const next = new Map(prev);
        const existing = next.get(k) ?? [];
        const byId = new Map<string, CachedMessage>();
        if (before) {
          for (const m of mapped) byId.set(m.message_id, m);
          for (const m of existing) byId.set(m.message_id, m);
        } else {
          for (const m of existing) byId.set(m.message_id, m);
          for (const m of mapped) byId.set(m.message_id, m);
        }
        const merged = [...byId.values()].sort(
          (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
        );
        next.set(k, merged);
        return next;
      });
      queuePopoutSync(accountKey, channelId);
      setHistoryMetaByConv((prev) =>
        new Map(prev).set(k, {
          hasMore: page.has_more,
          nextBeforeId: page.next_before_id ?? mapped[0]?.message_id ?? null,
          nextBeforeCreatedAt: page.next_before_created_at ?? mapped[0]?.created_at ?? null,
          skippedCount: page.skipped.length,
          missingEpochs: page.missing_epochs,
          loadingOlder: false,
        }),
      );
    },
    [],
  );

  // Load messages, members, traces, custom emojis, slash commands & hearth status when active conversation changes.
  useEffect(() => {
    if (!activeConv) return;
    const manager = managerRef.current;
    const acc = manager?.getAccount(activeConv.accountKey);
    if (!manager || !acc) return;
    const k = convKey(activeConv.accountKey, activeConv.channelId);
    let cancelled = false;
    let serverLoaded = false;

    void storeListMessages(activeConv.accountKey, activeConv.channelId, 500)
      .then((rows) => {
        if (cancelled || serverLoaded) return;
        setMessagesByConv((prev) => {
          const next = new Map(prev);
          const existing = next.get(k) ?? [];
          const byId = new Map<string, CachedMessage>();
          for (const m of rows) byId.set(m.message_id, m);
          for (const m of existing) byId.set(m.message_id, m);
          const merged = [...byId.values()].sort(
            (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
          );
          next.set(k, merged);
          return next;
        });
        setHistoryMetaByConv((prev) =>
          new Map(prev).set(k, {
            hasMore: rows.length >= 50,
            nextBeforeId: rows[0]?.message_id ?? null,
            nextBeforeCreatedAt: rows[0]?.created_at ?? null,
            skippedCount: 0,
            missingEpochs: [],
            loadingOlder: false,
          }),
        );
      })
      .catch(() => {});

    void reloadMessagesFromServer(activeConv.accountKey, activeConv.channelId)
      .then(() => {
        serverLoaded = true;
        if (cancelled) return;
        const latest = messagesByConvRef.current.get(k);
        const lastId = latest?.[latest.length - 1]?.message_id ?? null;
        void manager.markConversationRead(activeConv.accountKey, activeConv.channelId, lastId);
      })
      .catch(() => {});

    void emojiCacheRef.current
      .refreshServerEmojis(activeConv.accountKey, acc.client, activeConv.channelId)
      .then((map) => {
        if (!cancelled) {
          setCustomEmojisByAcc((prev) => new Map(prev).set(activeConv.accountKey, map));
        }
      });

    void fetchChannelCommands(acc, activeConv.channelId).then((cmds) => {
      if (!cancelled) setSlashCommands(cmds);
    });
    void fetchDecryptedTraces(acc, activeConv.channelId).then((nextTraces) => {
      if (!cancelled) setTraces(nextTraces);
    });
    void fetchHearthStatus(acc).then((status) => {
      if (!cancelled) setHearthStatus(status);
    });

    if (activeConv.kind === "channel") {
      void acc.client
        .listChannelMembers(activeConv.channelId)
        .then((res) => {
          if (cancelled) return;
          const items = Array.isArray(res) ? res : res.items;
          setMembers(
            items.map((m) => ({
              userId: m.user_id,
              name: m.display_name || m.username,
              role: m.role,
              presence: acc.friends.find((f) => f.peer_user_id === m.user_id)?.presence ?? "offline",
            })),
          );
        })
        .catch(() => {
          if (!cancelled) setMembers([]);
        });
    } else if (activeConv.kind === "group_dm") {
      const dm = acc.dms.find((d) => d.channel_id === activeConv.channelId);
      setMembers(
        (dm?.participants ?? []).map((p) => ({
          userId: p.id,
          name: p.display_name || p.handle,
          role: p.id === acc.payload.user_id ? "you" : "member",
          presence: acc.friends.find((f) => f.peer_user_id === p.id)?.presence ?? "offline",
        })),
      );
    } else {
      setMembers(
        acc.friends
          .filter((f): f is typeof f & { peer_user_id: string } =>
            Boolean(f.peer_user_id) && f.peer_user_id === activeConv.peerUserId,
          )
          .map((f) => ({
            userId: f.peer_user_id,
            name: f.display_name || f.peer_handle,
            role: "peer",
            presence: f.presence ?? "offline",
          })),
      );
    }

    // Fetch avatars opportunistically for friends.
    for (const f of acc.friends.slice(0, 32)) {
      if (!f.peer_user_id) continue;
      const peerId = f.peer_user_id;
      const avKey = `${acc.accountKey}::${peerId}`;
      if (avatarCacheRef.current.hasFreshEntry(acc.accountKey, peerId).hit) continue;
      void avatarCacheRef.current.fetchAvatar(acc.accountKey, acc.client, peerId).then((url) => {
        if (!cancelled && url) setAvatarUrls((prev) => new Map(prev).set(avKey, url));
      });
    }

    return () => {
      cancelled = true;
    };
  }, [activeConv?.accountKey, activeConv?.channelId]);

  const openPeerFingerprint = useCallback(
    async (accountKey: string, userId: string, peerName: string, channelId?: string) => {
      const manager = managerRef.current;
      const acc = manager?.getAccount(accountKey);
      if (!manager || !acc) {
        showToast("Account is not connected.");
        return;
      }
      try {
        const dm = channelId ? acc.dms.find((d) => d.channel_id === channelId) : acc.dms.find((d) => !d.is_group && d.peer_id === userId);
        const keys = dm
          ? await acc.client.getDmKeys(dm.dm_id, true)
          : channelId
            ? await acc.client.getChannelKeys(channelId, true)
            : [];
        const peerKeyObj = keys.find((k) => k.user_id === userId);
        if (!peerKeyObj) {
          showToast(`No identity key available for ${peerName} yet.`);
          return;
        }
        const computedFp = hexEncode(await acc.client.crypto.sha384(peerKeyObj.ik_sig_pub));
        setFpModal({
          peerName,
          fingerprint: formatSafetyCode(computedFp),
          rawFingerprint: computedFp,
          accountKey,
          userId,
          deviceId: peerKeyObj.device_id,
        });
      } catch (err) {
        if (err instanceof PortableTofuMismatchError) {
          const detail = err.message;
          const devMatch = /device:([0-9a-zA-Z-]+)/i.exec(detail);
          const fpMatch = /expected\s+([0-9a-f]+).*?got\s+([0-9a-f]+)/i.exec(detail);
          clearPeerVerified(accountKey, userId);
          setFpModal({
            peerName,
            fingerprint: formatSafetyCode(fpMatch?.[2] ?? ""),
            rawFingerprint: fpMatch?.[2],
            oldFingerprint: formatSafetyCode(fpMatch?.[1] ?? ""),
            isKeyChange: true,
            accountKey,
            userId,
            deviceId: devMatch?.[1],
          });
          return;
        }
        showToast(err instanceof Error ? err.message : `Could not fetch fingerprint for ${peerName}.`);
      }
    },
    [clearPeerVerified, showToast],
  );

  const openServerFingerprint = useCallback(
    async (accountKey: string) => {
      const manager = managerRef.current;
      const acc = manager?.getAccount(accountKey);
      if (!manager || !acc) {
        showToast("Account is not connected.");
        return;
      }
      const serverUrl = acc.payload.server_url;
      const serverPinKey = `server:${serverUrl.trim().replace(/\/+$/, "").toLowerCase()}`;
      const serverLabel = acc.payload.server_name || serverUrl;
      const pinnedFp = (await manager.tofuStore.get(serverPinKey).catch(() => undefined))?.toLowerCase();
      try {
        const info = await acc.client.getInfo(true);
        const rawFp = info.server_sig_fingerprint_sha384.trim().toLowerCase();
        const changed = Boolean(pinnedFp && pinnedFp !== rawFp);
        setFpModal({
          kind: "server",
          serverUrl,
          peerName: serverLabel,
          fingerprint: formatSafetyCode(rawFp),
          rawFingerprint: rawFp,
          oldFingerprint: changed && pinnedFp ? formatSafetyCode(pinnedFp) : undefined,
          isKeyChange: changed,
          alreadyVerified: Boolean(pinnedFp && pinnedFp === rawFp),
          accountKey,
        });
      } catch (err) {
        if (err instanceof PortableTofuMismatchError) {
          const fpMatch = /expected\s+([0-9a-f]+).*?got\s+([0-9a-f]+)/i.exec(err.message);
          const oldHex = fpMatch?.[1]?.toLowerCase() || pinnedFp || "";
          const newHex = fpMatch?.[2]?.toLowerCase() || "";
          setFpModal({
            kind: "server",
            serverUrl,
            peerName: serverLabel,
            fingerprint: formatSafetyCode(newHex),
            rawFingerprint: newHex,
            oldFingerprint: oldHex ? formatSafetyCode(oldHex) : undefined,
            isKeyChange: true,
            accountKey,
          });
          return;
        }
        const fallbackFp = acc.payload.server_sig_fingerprint?.trim().toLowerCase() || pinnedFp || "";
        if (!fallbackFp) {
          showToast(friendlySettingsError(err, "Could not fetch server fingerprint."));
          return;
        }
        setFpModal({
          kind: "server",
          serverUrl,
          peerName: serverLabel,
          fingerprint: formatSafetyCode(fallbackFp),
          rawFingerprint: fallbackFp,
          isKeyChange: false,
          alreadyVerified: Boolean(pinnedFp && pinnedFp === fallbackFp),
          accountKey,
        });
      }
    },
    [showToast],
  );

  const handleAccountDeleted = useCallback(
    async (deletedKey: string) => {
      const manager = managerRef.current;
      if (mediaStateRef.current.accountKey === deletedKey) {
        void mediaRef.current?.disconnect().catch(() => {});
        setShowMediaStage(false);
      }
      const oldIcon = serverIconsRef.current.get(deletedKey);
      if (oldIcon) {
        URL.revokeObjectURL(oldIcon);
        serverIconsRef.current.delete(deletedKey);
      }
      setServerIcons((prev) => {
        if (!prev.has(deletedKey)) return prev;
        const next = new Map(prev);
        next.delete(deletedKey);
        return next;
      });
      setMessagesByConv((prev) => {
        const next = new Map(prev);
        const prefix = `${deletedKey}::`;
        for (const k of [...next.keys()]) {
          if (k.startsWith(prefix)) next.delete(k);
        }
        return next;
      });
      setActiveConv((cur) => (cur?.accountKey === deletedKey ? null : cur));
      if (manager) {
        await manager.removeAccount(deletedKey, { skipLogout: true });
        const remaining = manager.getAccounts();
        setAccounts(remaining);
        setActiveView((cur) =>
          cur === deletedKey ? (remaining[0]?.accountKey ?? "home") : cur,
        );
      } else {
        setAccounts((prev) => prev.filter((a) => a.accountKey !== deletedKey));
        setActiveView((cur) => (cur === deletedKey ? "home" : cur));
      }
    },
    [],
  );

  const handleRequestPreview = useCallback(
    (meta: AttachmentMeta) => {
      if (!activeConv) return;
      const acc = managerRef.current?.getAccount(activeConv.accountKey);
      if (!acc) return;
      if (inflightPreviewsRef.current.has(meta.attachment_id) || failedPreviewsRef.current.has(meta.attachment_id)) {
        return;
      }
      inflightPreviewsRef.current.add(meta.attachment_id);
      void attachmentCacheRef.current
        .fetchPreview(acc, activeConv.channelId, meta)
        .then((url) => {
          if (url) {
            setPreviewUrls((prev) => new Map(prev).set(meta.attachment_id, url));
          } else {
            failedPreviewsRef.current.add(meta.attachment_id);
          }
        })
        .catch(() => {
          failedPreviewsRef.current.add(meta.attachment_id);
        })
        .finally(() => {
          inflightPreviewsRef.current.delete(meta.attachment_id);
        });
    },
    [activeConv],
  );

  const handleStartDm = useCallback(
    (accountKey: string, peerUserId: string, peerName: string) => {
      const manager = managerRef.current;
      const acc = manager?.getAccount(accountKey);
      if (!acc) return;
      void acc.client
        .createDm({ peerUserId })
        .then(async (dm) => {
          await manager?.refreshDirectoryState(accountKey);
          setActiveConv({
            accountKey,
            channelId: dm.channel_id,
            kind: "dm",
            title: peerName,
            serverName: acc.payload.server_name,
            peerUserId,
          });
          setShowMediaStage(false);
          setSidebarOpen(false);
        })
        .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
    },
    [showToast],
  );

  const preferredDevicesFromPrefs = useCallback(() => {
    const p = prefsRef.current;
    return {
      input: p.audio_input || p.input_device || "Default",
      output: p.audio_output || p.output_device || "Default",
      video: p.video_device || "Default",
    };
  }, []);

  const refreshMediaDevices = useCallback(() => {
    const media = mediaRef.current;
    if (!media) return;
    void media
      .enumerateDevices()
      .then(setMediaDevices)
      .catch(() => {});
  }, []);

  useEffect(() => {
    reloadMessagesRef.current = (ak, cid) => reloadMessagesFromServer(ak, cid);
  }, [reloadMessagesFromServer]);

  useEffect(() => {
    if (!keystore?.unlocked) return;
    const md = navigator?.mediaDevices;
    if (!md || typeof md.addEventListener !== "function") return;
    const onChange = () => refreshMediaDevices();
    md.addEventListener("devicechange", onChange);
    return () => md.removeEventListener("devicechange", onChange);
  }, [keystore?.unlocked, refreshMediaDevices]);

  const handleJoinVideoChannel = useCallback(
    (accountKey: string, channelId: string, title: string) => {
      const manager = managerRef.current;
      const acc = manager?.getAccount(accountKey);
      const media = mediaRef.current;
      if (!manager || !acc || !media) {
        showToast("Account or media engine is not ready.");
        return;
      }
      setSidebarOpen(false);
      void manager
        .ensureChannelCek(accountKey, channelId, { isDm: false })
        .then(() =>
          media.joinVideoChannel(acc, channelId, title, {
            inputMode: prefsRef.current.input_mode,
            preferredDevices: preferredDevicesFromPrefs(),
          }),
        )
        .then(() => {
          setShowMediaStage(true);
          refreshMediaDevices();
        })
        .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
    },
    [preferredDevicesFromPrefs, refreshMediaDevices, showToast],
  );

  const handleStartDmCall = useCallback(
    (accountKey: string, dmChannelId: string, title: string, callType: "audio" | "video") => {
      const manager = managerRef.current;
      const acc = manager?.getAccount(accountKey);
      const media = mediaRef.current;
      if (!manager || !acc || !media) {
        showToast("Account or media engine is not ready.");
        return;
      }
      const dm = acc.dms.find((d) => d.channel_id === dmChannelId || d.dm_id === dmChannelId);
      const dmId = dm?.dm_id ?? dmChannelId;
      const cekChannelId = dm?.channel_id ?? dmChannelId;
      void manager
        .ensureChannelCek(accountKey, cekChannelId, { isDm: true })
        .then(() =>
          media.ringDmCall(acc, dmId, title, callType, {
            inputMode: prefsRef.current.input_mode,
            preferredDevices: preferredDevicesFromPrefs(),
          }),
        )
        .then(() => {
          setShowMediaStage(true);
          refreshMediaDevices();
        })
        .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
    },
    [preferredDevicesFromPrefs, refreshMediaDevices, showToast],
  );

  const handleAcceptIncomingCall = useCallback(
    (asVideo: boolean) => {
      const inc = incomingCallRef.current;
      if (!inc) return;
      const manager = managerRef.current;
      const acc = manager?.getAccount(inc.accountKey);
      const media = mediaRef.current;
      setIncomingCall(null);
      if (!manager || !acc || !media) {
        showToast("Account is not connected.");
        return;
      }
      const dm = acc.dms.find((d) => d.dm_id === inc.dmId || d.channel_id === inc.dmId);
      const cekChannelId = dm?.channel_id ?? inc.dmId;
      void manager
        .ensureChannelCek(inc.accountKey, cekChannelId, { isDm: true })
        .then(() =>
          media.acceptDmCall(acc, inc.dmId, inc.callId, inc.callerName, asVideo, {
            inputMode: prefsRef.current.input_mode,
            preferredDevices: preferredDevicesFromPrefs(),
          }),
        )
        .then(() => {
          setShowMediaStage(true);
          refreshMediaDevices();
        })
        .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
    },
    [preferredDevicesFromPrefs, refreshMediaDevices, showToast],
  );

  const handleDeclineIncomingCall = useCallback(() => {
    const inc = incomingCallRef.current;
    setIncomingCall(null);
    if (!inc) return;
    const acc = managerRef.current?.getAccount(inc.accountKey);
    if (acc) {
      void mediaRef.current?.declineDmCall(acc, inc.dmId, inc.callId).catch(() => {});
    }
  }, []);

  const handleToggleMediaMic = useCallback(() => {
    const media = mediaRef.current;
    if (!media) return;
    const next = !media.getState().micEnabled;
    void media.setMicEnabled(next).catch((err) => showToast(err instanceof Error ? err.message : String(err)));
  }, [showToast]);

  const handleToggleMediaCam = useCallback(() => {
    const media = mediaRef.current;
    if (!media) return;
    const next = !media.getState().camEnabled;
    void media.setCamEnabled(next).catch((err) => showToast(err instanceof Error ? err.message : String(err)));
  }, [showToast]);

  const handleToggleMediaDeafen = useCallback(() => {
    const media = mediaRef.current;
    if (!media) return;
    media.setDeafened(!media.getState().deafened);
  }, []);

  const handleToggleMediaScreenShare = useCallback(
    (appAudioTargetId?: string) => {
      const media = mediaRef.current;
      if (!media) return;
      if (media.getState().screenSharing) {
        void media.stopScreenShare().catch((err) => showToast(err instanceof Error ? err.message : String(err)));
      } else {
        void media
          .startScreenShare({ preset: "720p30", includeAudio: true, appAudioTargetId })
          .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
      }
    },
    [showToast],
  );

  const handleDisconnectMedia = useCallback(() => {
    void mediaRef.current?.disconnect().catch(() => {});
    setShowMediaStage(false);
  }, []);

  const activeAccount = useMemo(() => {
    if (activeConv) {
      return accounts.find((a) => a.accountKey === activeConv.accountKey);
    }
    if (activeView !== "home") {
      return accounts.find((a) => a.accountKey === activeView);
    }
    return accounts[0];
  }, [accounts, activeView, activeConv]);

  const sidebarAccount = useMemo(() => {
    if (activeView !== "home") {
      return accounts.find((a) => a.accountKey === activeView);
    }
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
    const me = members.find((m) => m.userId === sidebarAccount.payload.user_id);
    return me?.role;
  }, [sidebarAccount, members]);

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

  const shellClass = `desktop-shell${inspectorOpen ? "" : " no-inspector"}`;

  return (
    <div className={shellClass}>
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
        onSelectHome={() => setActiveView("home")}
        onSelectAccount={(ak) => {
          setActiveView(ak);
          const acc = accounts.find((a) => a.accountKey === ak);
          if (acc) {
            void fetchHearthStatus(acc).then(setHearthStatus);
          }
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
        collapseOffline={prefs.collapse_offline_group}
        globalPresence={prefs.global_presence}
        soundsEnabled={prefs.sounds_enabled}
        userRole={userRole}
        onToggleCollapseOffline={() => updatePrefs({ collapse_offline_group: !prefs.collapse_offline_group })}
        onSelectConversation={(ref) => {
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
          showToast(`Friend request sent to ${handle}`);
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
          onDisconnect={handleDisconnectMedia}
          onSetVolume={(id, vol) => mediaRef.current?.setParticipantVolume(id, vol)}
          onSetLocalMute={(id, muted) => mediaRef.current?.setParticipantMuted(id, muted)}
          onSetScreenWatched={(id, watched) => mediaRef.current?.setScreenWatched(id, watched)}
          onSetSpotlight={(id) => mediaRef.current?.setSpotlight(id)}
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
          onCloseStage={() => setShowMediaStage(false)}
        />
      ) : activeConv && activeAccount ? (
        <ChatView
          conversation={activeConv}
          currentUserId={activeAccount.payload.user_id}
          messages={activeMessages}
          historyMeta={activeHistoryMeta}
          customEmojis={customEmojisByAcc.get(activeConv.accountKey) ?? new Map()}
          previewUrls={previewUrls}
          avatarUrls={avatarUrls}
          p2pStates={p2pStates}
          slashCommands={slashCommands}
          retentionMode={activeRetention}
          supportsDeleteOnDelivery={Boolean(managerRef.current?.supportsDeleteOnDelivery(activeConv.accountKey))}
          contactVerified={activeContactVerified}
          inspectorOpen={inspectorOpen}
          sidebarOpen={sidebarOpen}
          uploadingAttachment={uploadingAttachment}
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
              ?.setDmRetention(
                activeConv.accountKey,
                dm.dm_id,
                apiMode,
                mode === "disappearing" ? 3600 : null,
              )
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
          onEdit={async (msgId, newText) => {
            const manager = managerRef.current;
            if (!manager) return;
            if (manager.shouldSendDeniableDm(activeConv.accountKey, activeConv.channelId)) {
              const msg = "Editing is disabled in deniable direct message mode.";
              showToast(msg);
              throw new Error(msg);
            }
            const k = convKey(activeConv.accountKey, activeConv.channelId);
            const target = (messagesByConv.get(k) ?? []).find((m) => m.message_id === msgId);
            if (!target) return;
            try {
              const edited = await activeAccount.client.editMessage(
                activeConv.channelId,
                msgId,
                newText,
                target.epoch,
                { deniable: false },
              );
              let prevBody: MessageBodyData = { body: newText };
              try {
                prevBody = { ...(JSON.parse(target.body_json) as MessageBodyData), body: newText };
              } catch {
                // keep default
              }
              const updated: CachedMessage = {
                ...target,
                edited_at: String(edited.edited_at ?? new Date().toISOString()),
                body_json: JSON.stringify(prevBody),
                search_text: newText,
              };
              await storeUpsertMessages([updated]);
              setMessagesByConv((prev) => {
                const next = new Map(prev);
                const list = (next.get(k) ?? []).map((m) => (m.message_id === msgId ? updated : m));
                next.set(k, list);
                return next;
              });
              queuePopoutSync(activeConv.accountKey, activeConv.channelId);
            } catch (err) {
              showToast(err instanceof Error ? err.message : String(err));
              throw err;
            }
          }}
          onDelete={async (msgId) => {
            try {
              await activeAccount.client.deleteMessage(activeConv.channelId, msgId);
              await storeDeleteCachedMessage(activeConv.accountKey, activeConv.channelId, msgId);
              const k = convKey(activeConv.accountKey, activeConv.channelId);
              setMessagesByConv((prev) => {
                const next = new Map(prev);
                const list = (next.get(k) ?? []).filter((m) => m.message_id !== msgId);
                next.set(k, list);
                return next;
              });
              queuePopoutSync(activeConv.accountKey, activeConv.channelId);
            } catch (err) {
              showToast(err instanceof Error ? err.message : String(err));
            }
          }}
          onLoadOlder={async () => {
            const k = convKey(activeConv.accountKey, activeConv.channelId);
            const meta = historyMetaByConv.get(k);
            setHistoryMetaByConv((prev) => {
              const cur = prev.get(k);
              if (!cur) return prev;
              return new Map(prev).set(k, { ...cur, loadingOlder: true });
            });
            try {
              await reloadMessagesFromServer(activeConv.accountKey, activeConv.channelId, {
                id: meta?.nextBeforeId,
                createdAt: meta?.nextBeforeCreatedAt,
              });
            } catch (err) {
              setHistoryMetaByConv((prev) => {
                const cur = prev.get(k);
                if (!cur) return prev;
                return new Map(prev).set(k, { ...cur, loadingOlder: false });
              });
              showToast(err instanceof Error ? err.message : String(err));
            }
          }}
          onAttachFile={async (file) => {
            setUploadingAttachment(true);
            try {
              const res = await attachmentCacheRef.current.uploadEncryptedAttachment(
                activeAccount,
                activeConv.channelId,
                file,
              );
              if (res.suggestP2p) {
                const dm = activeAccount.dms.find((d) => d.channel_id === activeConv.channelId);
                if (activeConv.kind === "dm" && dm && !dm.is_group && activeConv.peerUserId && p2pRef.current && managerRef.current) {
                  const { epoch } = await managerRef.current.ensureChannelCek(
                    activeConv.accountKey,
                    activeConv.channelId,
                    { isDm: true },
                  );
                  await p2pRef.current.sendFileDirect(
                    activeAccount,
                    dm.dm_id,
                    activeConv.peerUserId,
                    epoch,
                    file,
                  );
                  showToast(`Started direct P2P transfer for ${file.name}.`);
                } else {
                  const capMiB = Math.round((activeAccount.payload.max_upload_bytes ?? 25 * 1024 * 1024) / (1024 * 1024));
                  showToast(`File exceeds server upload limit (${capMiB} MiB). Direct P2P transfer is only available in 1:1 DMs.`);
                }
                return;
              }
              if (res.meta) {
                await handleSendTo(activeConv.accountKey, activeConv.channelId, "", null, [res.meta]);
                showToast(`Sent encrypted attachment: ${res.meta.filename}`);
              }
            } catch (err) {
              showToast(err instanceof Error ? err.message : `Upload failed: ${file.name}`);
            } finally {
              setUploadingAttachment(false);
            }
          }}
          onDownloadAttachment={async (meta) => {
            try {
              await attachmentCacheRef.current.downloadAndSave(activeAccount, activeConv.channelId, meta);
            } catch (err) {
              showToast(err instanceof Error ? err.message : String(err));
            }
          }}
          onRequestPreview={handleRequestPreview}
          onOpenLightbox={(src, meta) => setLightbox({ src, meta })}
          onVotePoll={async (poll: PollView, optionId: string) => {
            try {
              await activeAccount.client.votePoll(poll.id, optionId);
              const k = convKey(activeConv.accountKey, activeConv.channelId);
              setMessagesByConv((prev) => {
                const next = new Map(prev);
                const list = (next.get(k) ?? []).map((m) => {
                  if (m.message_id !== poll.message_id) return m;
                  try {
                    const body = JSON.parse(m.body_json) as MessageBodyData;
                    if (!body.poll) return m;
                    const options = body.poll.options.map((opt) => {
                      if (opt.id === optionId) {
                        const toggled = !opt.votedByMe;
                        return { ...opt, votedByMe: toggled, votes: Math.max(0, opt.votes + (toggled ? 1 : -1)) };
                      }
                      if (!body.poll!.allows_multi_select && opt.votedByMe) {
                        return { ...opt, votedByMe: false, votes: Math.max(0, opt.votes - 1) };
                      }
                      return opt;
                    });
                    const updatedPoll: PollView = {
                      ...body.poll,
                      options,
                      totalVotes: options.reduce((s, o) => s + o.votes, 0),
                    };
                    const updatedMsg = { ...m, body_json: JSON.stringify({ ...body, poll: updatedPoll }) };
                    void storeUpsertMessages([updatedMsg]).catch(() => {});
                    return updatedMsg;
                  } catch {
                    return m;
                  }
                });
                next.set(k, list);
                return next;
              });
              queuePopoutSync(activeConv.accountKey, activeConv.channelId);
            } catch (err) {
              showToast(err instanceof Error ? err.message : String(err));
            }
          }}
          onClosePoll={async (poll: PollView) => {
            try {
              await activeAccount.client.closePoll(poll.id);
              const k = convKey(activeConv.accountKey, activeConv.channelId);
              setMessagesByConv((prev) => {
                const next = new Map(prev);
                const list = (next.get(k) ?? []).map((m) => {
                  if (m.message_id !== poll.message_id) return m;
                  try {
                    const body = JSON.parse(m.body_json) as MessageBodyData;
                    if (!body.poll) return m;
                    const updatedMsg = {
                      ...m,
                      body_json: JSON.stringify({ ...body, poll: { ...body.poll, closed: true } }),
                    };
                    void storeUpsertMessages([updatedMsg]).catch(() => {});
                    return updatedMsg;
                  } catch {
                    return m;
                  }
                });
                next.set(k, list);
                return next;
              });
              queuePopoutSync(activeConv.accountKey, activeConv.channelId);
              showToast("Poll closed");
            } catch (err) {
              showToast(err instanceof Error ? err.message : String(err));
            }
          }}
          onReact={async (messageId, emoji, removeSlotId) => {
            try {
              const k = convKey(activeConv.accountKey, activeConv.channelId);
              if (removeSlotId) {
                await activeAccount.client.removeReaction(activeConv.channelId, messageId, removeSlotId);
                setMessagesByConv((prev) => {
                  const next = new Map(prev);
                  const list = (next.get(k) ?? []).map((m) => {
                    if (m.message_id !== messageId) return m;
                    try {
                      const body = JSON.parse(m.body_json) as MessageBodyData;
                      const reactions = (body.reactions ?? [])
                        .map((r) => {
                          if (r.emoji !== emoji) return r;
                          const nextSlots = r.slotIds.filter((s) => s !== removeSlotId);
                          return {
                            ...r,
                            count: Math.max(0, r.count - 1),
                            mine: nextSlots.length > 0 && r.mine,
                            slotIds: nextSlots,
                          };
                        })
                        .filter((r) => r.count > 0);
                      const updatedMsg = { ...m, body_json: JSON.stringify({ ...body, reactions }) };
                      void storeUpsertMessages([updatedMsg]).catch(() => {});
                      return updatedMsg;
                    } catch {
                      return m;
                    }
                  });
                  next.set(k, list);
                  return next;
                });
                queuePopoutSync(activeConv.accountKey, activeConv.channelId);
                return;
              }
              const slotId = await addEncryptedReaction(activeAccount, activeConv.channelId, messageId, emoji);
              setMessagesByConv((prev) => {
                const next = new Map(prev);
                const list = (next.get(k) ?? []).map((m) => {
                  if (m.message_id !== messageId) return m;
                  try {
                    const body = JSON.parse(m.body_json) as MessageBodyData;
                    const reactions = [...(body.reactions ?? [])];
                    const idx = reactions.findIndex((r) => r.emoji === emoji);
                    if (idx >= 0) {
                      const existing = reactions[idx];
                      reactions[idx] = {
                        ...existing,
                        count: existing.count + 1,
                        mine: true,
                        slotIds: [...existing.slotIds, slotId],
                      };
                    } else {
                      reactions.push({ emoji, count: 1, mine: true, slotIds: [slotId] });
                    }
                    const updatedMsg = { ...m, body_json: JSON.stringify({ ...body, reactions }) };
                    void storeUpsertMessages([updatedMsg]).catch(() => {});
                    return updatedMsg;
                  } catch {
                    return m;
                  }
                });
                next.set(k, list);
                return next;
              });
              queuePopoutSync(activeConv.accountKey, activeConv.channelId);
            } catch (err) {
              showToast(err instanceof Error ? err.message : String(err));
            }
          }}
          onAcceptP2p={(transferId) => {
            void p2pRef.current?.acceptOffer(transferId).catch((err) => {
              showToast(err instanceof Error ? err.message : String(err));
            });
          }}
          onCancelP2p={(transferId) => {
            p2pRef.current?.cancel(transferId);
          }}
          onOpenPollModal={() => setShowPollModal(true)}
          onOpenArchiveModal={() => setShowArchiveModal(true)}
          onOpenFingerprint={() => {
            if (!activeConv.peerUserId) {
              showToast("Safety fingerprint is only available for direct messages.");
              return;
            }
            void openPeerFingerprint(
              activeConv.accountKey,
              activeConv.peerUserId,
              activeConv.title,
              activeConv.channelId,
            );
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
          const hits = await storeSearchMessages(query.trim(), 50, opts);
          setSearchHits(hits);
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
            title: dm
              ? dm.peer_display_name || dm.peer_handle || hit.author_name
              : ch?.name || hit.author_name,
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

      {mediaState.status !== "idle" && (
        <VoiceDock
          className="mobile-floating-voice-dock"
          media={mediaState}
          onFocusStage={() => setShowMediaStage(true)}
          onToggleMic={handleToggleMediaMic}
          onToggleDeafen={handleToggleMediaDeafen}
          onToggleScreenShare={handleToggleMediaScreenShare}
          onDisconnect={handleDisconnectMedia}
        />
      )}

      {showSettings && (
        <SettingsModal
          prefs={prefs}
          customThemes={customThemes}
          accounts={accounts}
          activeAccount={activeAccount}
          devices={mediaDevices}
          hotkeyStatus={hotkeyStatus}
          currentSteamActivity={steamRef.current?.getLastActivity() ?? null}
          onRefreshDevices={refreshMediaDevices}
          onUpdatePrefs={updatePrefs}
          onSaveCustomTheme={(entry) => {
            setCustomThemes((prev) => {
              const next = { ...prev, [entry.id]: entry };
              const serializable: Record<string, { name: string; tokens: Record<string, string> }> = {};
              for (const [id, item] of Object.entries(next)) {
                serializable[id] = { name: item.name, tokens: item.tokens };
              }
              updatePrefs({ custom_themes: serializable });
              return next;
            });
          }}
          onDeleteCustomTheme={(id) => {
            setCustomThemes((prev) => {
              const next = { ...prev };
              delete next[id];
              const serializable: Record<string, { name: string; tokens: Record<string, string> }> = {};
              for (const [k, item] of Object.entries(next)) {
                serializable[k] = { name: item.name, tokens: item.tokens };
              }
              updatePrefs({ custom_themes: serializable });
              return next;
            });
          }}
          onAccountRefresh={async (accountKey) => {
            const targetKey = accountKey ?? activeAccount?.accountKey;
            if (!targetKey || !managerRef.current) return;
            await managerRef.current.refreshDirectoryState(targetKey);
          }}
          onAccountDeleted={handleAccountDeleted}
          onSignOutDevice={async (ak) => {
            const manager = managerRef.current;
            if (mediaStateRef.current.accountKey === ak) {
              void mediaRef.current?.disconnect().catch(() => {});
              setShowMediaStage(false);
            }
            const oldIcon = serverIconsRef.current.get(ak);
            if (oldIcon) {
              URL.revokeObjectURL(oldIcon);
              serverIconsRef.current.delete(ak);
            }
            setServerIcons((prev) => {
              if (!prev.has(ak)) return prev;
              const next = new Map(prev);
              next.delete(ak);
              return next;
            });
            setMessagesByConv((prev) => {
              const next = new Map(prev);
              const prefix = `${ak}::`;
              for (const k of [...next.keys()]) {
                if (k.startsWith(prefix)) next.delete(k);
              }
              return next;
            });
            setActiveConv((cur) => (cur?.accountKey === ak ? null : cur));
            if (manager) {
              await manager.removeAccount(ak, { skipLogout: false });
              const remaining = manager.getAccounts();
              setAccounts(remaining);
              setActiveView((cur) => (cur === ak ? (remaining[0]?.accountKey ?? "home") : cur));
            }
            showToast("Signed out of this device.");
          }}
          onReconnectAccount={() => {
            setShowSettings(false);
            setShowOnboarding(true);
          }}
          onAvatarChanged={(ak, userId) => {
            const acc = managerRef.current?.getAccount(ak);
            if (!acc) return;
            const avKey = `${ak}::${userId}`;
            avatarCacheRef.current.invalidate(ak, userId);
            void avatarCacheRef.current.fetchAvatar(ak, acc.client, userId).then((url) => {
              setAvatarUrls((prev) => {
                const next = new Map(prev);
                if (url) next.set(avKey, url);
                else next.delete(avKey);
                return next;
              });
            });
          }}
          onOpenFingerprint={(accountKey) => {
            const target = accounts.find((a) => a.accountKey === accountKey) ?? activeAccount;
            if (!target) return;
            setShowSettings(false);
            void openServerFingerprint(target.accountKey);
          }}
          onShowToast={(msg) => showToast(msg)}
          onLockKeystore={() => {
            setShowSettings(false);
            setShowAdmin(false);
            setShowGroupDm(false);
            setShowMetaContact(false);
            setShowPollModal(false);
            setShowArchiveModal(false);
            setShowOnboarding(false);
            setFpModal(null);
            setLightbox(null);
            lockedCleanlyRef.current = true;
            for (const entry of activeStreamPopoutsRef.current.values()) {
              emitStreamPopoutSync({
                accountKey: entry.accountKey,
                channelId: entry.channelId,
                streamerIdentity: entry.identity,
                streamerName: entry.name,
                active: false,
              });
            }
            activeStreamPopoutsRef.current.clear();
            setStreamPopoutIdentities([]);
            void mediaRef.current?.disconnect().catch(() => {});
            void invoke("windows_close_all_popouts").catch(() => {});
            steamRef.current?.dispose();
            setIncomingCall(null);
            setRemoteActivities(new Map());
            setShowMediaStage(false);
            setMediaState({ ...INITIAL_MEDIA_STATE });
            setMessagesByConv(new Map());
            setHistoryMetaByConv(new Map());
            setTraces([]);
            setSearchHits([]);
            setMembers([]);
            setAccounts([]);
            setActiveConv(null);
            setActiveView("home");
            for (const url of serverIconsRef.current.values()) {
              URL.revokeObjectURL(url);
            }
            serverIconsRef.current.clear();
            setServerIcons(new Map());
            void storeLock().then((st) => setKeystore(st));
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {incomingCall && (
        <IncomingCallModal
          call={incomingCall}
          avatarUrl={avatarUrls.get(`${incomingCall.accountKey}::${incomingCall.callerId}`)}
          onAcceptAudio={() => handleAcceptIncomingCall(false)}
          onAcceptVideo={() => handleAcceptIncomingCall(true)}
          onDecline={handleDeclineIncomingCall}
        />
      )}

      {showAdmin && sidebarAccount && (
        <AdminModal
          serverName={sidebarAccount.payload.server_name}
          role={userRole || "member"}
          client={sidebarAccount.client}
          channels={sidebarAccount.channels}
          currentUserId={sidebarAccount.payload.user_id}
          onOpenArchiveImport={(channelId) => {
            if (channelId) {
              const ch = sidebarAccount.channels.find((c) => c.id === channelId);
              if (ch) {
                setActiveConv({
                  accountKey: sidebarAccount.accountKey,
                  channelId: ch.id,
                  kind: "channel",
                  title: ch.name,
                  serverName: sidebarAccount.payload.server_name,
                  isArchived: Boolean(ch.is_archived),
                });
              }
            }
            setShowAdmin(false);
            setShowArchiveModal(true);
          }}
          onChannelsChanged={() => {
            void managerRef.current?.refreshDirectoryState(sidebarAccount.accountKey);
          }}
          onAssetsChanged={() => {
            refreshServerIcon(sidebarAccount.accountKey, sidebarAccount);
            const curConv = activeConvRef.current;
            const emojiCid =
              curConv?.accountKey === sidebarAccount.accountKey
                ? curConv.channelId
                : sidebarAccount.channels[0]?.id;
            void emojiCacheRef.current
              .refreshServerEmojis(sidebarAccount.accountKey, sidebarAccount.client, emojiCid)
              .then((map) =>
                setCustomEmojisByAcc((prev) => new Map(prev).set(sidebarAccount.accountKey, map)),
              );
          }}
          onShowToast={(msg) => showToast(msg)}
          onClose={() => setShowAdmin(false)}
        />
      )}

      {showGroupDm && managerRef.current && (
        <GroupDmModal
          accounts={accounts}
          existingDm={manageGroupDm}
          onEnsureChannelCek={(ak, cid, isDm) =>
            managerRef.current!.ensureChannelCek(ak, cid, { isDm })
          }
          onPersistAccount={(ak) => managerRef.current!.persistAccount(ak)}
          onDone={(ak) => {
            setShowGroupDm(false);
            setManageGroupDm(null);
            void managerRef.current?.refreshDirectoryState(ak).then(() => {
              setAccounts(managerRef.current?.getAccounts() ?? []);
            });
          }}
          onClose={() => {
            setShowGroupDm(false);
            setManageGroupDm(null);
          }}
        />
      )}

      {showMetaContact && (() => {
        let seedFriend: { accountKey: string; peerUserId: string; handle: string; displayName: string } | null = null;
        for (const a of accounts) {
          const f = a.friends.find((fr) => fr.status === "accepted" && fr.peer_user_id);
          if (f && f.peer_user_id) {
            seedFriend = {
              accountKey: a.accountKey,
              peerUserId: f.peer_user_id,
              handle: f.peer_handle,
              displayName: f.display_name || f.peer_handle,
            };
            break;
          }
        }
        if (!seedFriend) return null;
        return (
          <MetaContactModal
            seed={seedFriend}
            accounts={accounts}
            onSave={(contact) => {
              void storeUpsertMetaContact(contact).then(async () => {
                setMetaContacts(await storeListMetaContacts());
                setShowMetaContact(false);
              });
            }}
            onClose={() => setShowMetaContact(false)}
          />
        );
      })()}

      {showPollModal && activeAccount && activeConv && (
        <PollModal
          onCreate={async (q, opts, multi) => {
            const poll = await createEncryptedPoll(activeAccount, activeConv.channelId, q, opts, multi);
            const k = convKey(activeConv.accountKey, activeConv.channelId);
            const latest = activeAccount.client.getLatestChannelCek(activeConv.channelId);
            const cached: CachedMessage = {
              account_key: activeConv.accountKey,
              channel_id: activeConv.channelId,
              message_id: poll.message_id,
              author_id: activeAccount.payload.user_id,
              author_name: activeAccount.payload.display_name,
              epoch: latest?.epoch ?? 1,
              created_at: new Date().toISOString(),
              edited_at: null,
              reply_to_id: null,
              message_type: "poll",
              body_json: JSON.stringify({ body: "", poll } satisfies MessageBodyData),
              search_text: poll.question,
              verified: true,
            };
            await storeUpsertMessages([cached]);
            setMessagesByConv((prev) => {
              const next = new Map(prev);
              const list = [...(next.get(k) ?? []), cached];
              next.set(k, list);
              return next;
            });
            queuePopoutSync(activeConv.accountKey, activeConv.channelId);
            showToast("Encrypted poll created");
          }}
          onClose={() => setShowPollModal(false)}
        />
      )}

      {showArchiveModal && activeAccount && activeConv && (
        <ArchiveImportModal
          channelTitle={activeConv.title}
          onImport={async (parsed: ArchiveParseResult, signal: AbortSignal, onProgress: (p: ArchiveImportProgress) => void) => {
            const { epoch } = await managerRef.current!.ensureChannelCek(
              activeConv.accountKey,
              activeConv.channelId,
            );
            const result = await uploadArchiveMessages({
              client: activeAccount.client,
              channelId: activeConv.channelId,
              epoch,
              messages: parsed.messages,
              signal,
              onProgress,
            });
            if (result.done > 0) {
              await reloadMessagesFromServer(activeConv.accountKey, activeConv.channelId).catch(() => {});
            }
            return result;
          }}
          onClose={() => setShowArchiveModal(false)}
        />
      )}

      {lightbox && activeAccount && activeConv && (
        <ImageLightbox
          src={lightbox.src}
          filename={lightbox.meta.filename}
          onDownload={() => void attachmentCacheRef.current.downloadAndSave(activeAccount, activeConv.channelId, lightbox.meta)}
          onClose={() => setLightbox(null)}
        />
      )}

      {fpModal && (
        <FingerprintModal
          peerName={fpModal.peerName}
          fingerprint={fpModal.fingerprint}
          oldFingerprint={fpModal.oldFingerprint}
          isKeyChange={fpModal.isKeyChange}
          alreadyVerified={
            fpModal.kind === "server"
              ? Boolean(fpModal.alreadyVerified)
              : Boolean(
                  fpModal.accountKey &&
                    fpModal.userId &&
                    prefs.verified_peers?.[peerKey(fpModal.accountKey, fpModal.userId)],
                )
          }
          onMarkVerified={
            fpModal.kind === "server" && fpModal.accountKey && fpModal.serverUrl && fpModal.rawFingerprint
              ? async () => {
                  const manager = managerRef.current;
                  if (!manager) throw new Error("Account manager unavailable.");
                  const serverPinKey = `server:${fpModal.serverUrl!.trim().replace(/\/+$/, "").toLowerCase()}`;
                  await manager.tofuStore.repinKey(serverPinKey, fpModal.rawFingerprint!.toLowerCase());
                  const acc = manager.getAccount(fpModal.accountKey!);
                  if (acc) {
                    acc.payload.server_sig_fingerprint = fpModal.rawFingerprint!.toLowerCase();
                    await manager.persistAccount(fpModal.accountKey!);
                  }
                  showToast(`Pinned server key for ${fpModal.peerName}`);
                }
              : fpModal.accountKey && fpModal.userId && fpModal.rawFingerprint
                ? async () => {
                    const pk = peerKey(fpModal.accountKey!, fpModal.userId!);
                    updatePrefs({
                      verified_peers: {
                        ...(prefsRef.current.verified_peers ?? {}),
                        [pk]: fpModal.rawFingerprint!,
                      },
                    });
                    showToast(`Verified ${fpModal.peerName}`);
                  }
                : undefined
          }
          onRepin={
            fpModal.isKeyChange && fpModal.accountKey && fpModal.rawFingerprint
              ? async () => {
                  const manager = managerRef.current;
                  if (!manager) throw new Error("Account manager unavailable.");
                  if (fpModal.kind === "server") {
                    if (!fpModal.serverUrl) {
                      throw new Error("Server URL unavailable for re-pinning.");
                    }
                    const serverPinKey = `server:${fpModal.serverUrl.trim().replace(/\/+$/, "").toLowerCase()}`;
                    const normalizedFp = fpModal.rawFingerprint!.toLowerCase();
                    await manager.tofuStore.repinKey(serverPinKey, normalizedFp);
                    const acc = manager.getAccount(fpModal.accountKey!);
                    if (acc) {
                      acc.payload.server_sig_fingerprint = normalizedFp;
                      await manager.persistAccount(fpModal.accountKey!);
                    }
                    showToast(`Re-pinned server key for ${fpModal.peerName}.`);
                    return;
                  }
                  if (!fpModal.deviceId) {
                    throw new Error("Device ID unavailable for re-pinning.");
                  }
                  const targetAcc = manager.getAccount(fpModal.accountKey!);
                  if (!targetAcc) {
                    throw new Error("Account disconnected.");
                  }
                  await manager
                    .getOriginTofuStore(targetAcc.payload.server_url)
                    .repinKey(
                      `device:${fpModal.deviceId.toLowerCase()}`,
                      fpModal.rawFingerprint!,
                    );
                  if (fpModal.userId) {
                    clearPeerVerified(fpModal.accountKey!, fpModal.userId);
                  }
                  showToast(`Re-pinned key for ${fpModal.peerName}. Please re-verify.`);
                }
              : undefined
          }
          onClose={() => setFpModal(null)}
        />
      )}

      {toast && <div className="toast-bar" role="status">{toast}</div>}
    </div>
  );
}
