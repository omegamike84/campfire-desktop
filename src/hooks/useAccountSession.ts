import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "preact/hooks";
import type { MutableRef } from "preact/hooks";
import type { PresenceStatus } from "@campfire/sdk/browser";
import { formatSafetyCode } from "../components/FingerprintModal";
import type { P2pOfferState } from "../components/ChatView";
import type { FingerprintModalState } from "../components/AppModals";
import {
  clearLegacyAudioProcessingLocalStorage,
  readAudioProcessingPrefs,
} from "../components/settings/settingsHelpers";
import { AccountManager, type AccountRuntimeState } from "../services/accountManager";
import type { AttachmentCache } from "../services/fileTransfer";
import { fetchChannelCommands } from "../services/desktopFeatures";
import type { AvatarCache } from "../services/avatarCache";
import type { EmojiCache } from "../services/emojiCache";
import { HotkeyService, type HotkeyStatus } from "../services/hotkeyService";
import { LiveKitJsMediaTransport, setActiveAudioProcessingPrefs } from "../services/mediaTransport";
import { maybeNotify } from "../services/notifications";
import { P2pTransferManager } from "../services/p2pTransfer";
import { playCue } from "../services/sounds";
import { SteamPresenceService } from "../services/steamPresence";
import {
  storeDeleteCachedMessage,
  storeListMetaContacts,
  storeLoadPreferences,
  storeSavePreferences,
} from "../sdk/storeClient";
import {
  clearLegacyThemeLocalStorage,
  loadThemeState,
  validateCustomTheme,
  type CustomThemeEntry,
} from "../themes";
import {
  DEFAULT_PREFERENCES,
  type CachedMessage,
  type ConversationRef,
  type DesktopPreferences,
  type IncomingCallInfo,
  type KeystoreStatus,
  type MediaState,
  type MessageBodyData,
  type MetaContact,
  type RemoteActivity,
} from "../types";
import { sanitizeSingleLineText } from "../utils/chatFormat";
import { convKey, emitStreamPopoutSync } from "./usePopoutController";

export interface PopoutPickedFilePayload {
  token: string;
  filename: string;
  size_bytes: number;
  mime_guess?: string;
  header_b64?: string;
}

export interface PopoutEventHandlers {
  onPopoutReady: (accountKey: string, channelId: string) => void;
  onPopoutSend: (accountKey: string, channelId: string, text: string, replyToId?: string | null) => Promise<void>;
  onPopoutEdit: (accountKey: string, channelId: string, messageId: string, text: string) => Promise<void>;
  onPopoutDelete: (accountKey: string, channelId: string, messageId: string) => Promise<void>;
  onPopoutLoadOlder: (accountKey: string, channelId: string) => Promise<void>;
  onPopoutRequestPreview: (accountKey: string, channelId: string, attachmentId: string) => void;
  onPopoutSaveAttachment: (accountKey: string, channelId: string, attachmentId: string, saveToken: string) => Promise<void>;
  onPopoutFilePicked: (accountKey: string, channelId: string, mode: "encrypted" | "p2p", picked: PopoutPickedFilePayload) => Promise<void>;
  onPopoutAction: (accountKey: string, channelId: string, kind: string, action: string) => void;
  onToggleUiModeRequested?: () => void;
  onLoadedPrefsUiMode?: (persistedMode: "desktop" | "pager") => void;
}

function peerKey(accountKey: string, userId: string): string {
  return `${accountKey}::${userId}`;
}

function normId(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase();
}

export interface UseAccountSessionParams {
  keystore: KeystoreStatus | null;
  managerRef: MutableRef<AccountManager | null>;
  p2pRef: MutableRef<P2pTransferManager | null>;
  mediaRef: MutableRef<LiveKitJsMediaTransport | null>;
  hotkeyRef: MutableRef<HotkeyService | null>;
  steamRef: MutableRef<SteamPresenceService | null>;
  attachmentCacheRef: MutableRef<AttachmentCache>;
  avatarCacheRef: MutableRef<AvatarCache>;
  emojiCacheRef: MutableRef<EmojiCache>;
  prefsRef: MutableRef<DesktopPreferences>;
  activeConvRef: MutableRef<ConversationRef | null>;
  mediaStateRef: MutableRef<MediaState>;
  incomingCallRef: MutableRef<IncomingCallInfo | null>;
  messagesByConvRef: MutableRef<Map<string, CachedMessage[]>>;
  reloadMessagesRef: MutableRef<((ak: string, cid: string) => Promise<void>) | null>;
  popoutHandlersRef?: MutableRef<PopoutEventHandlers>;
  activeStreamPopoutsRef: MutableRef<
    Map<string, { accountKey: string; channelId: string; identity: string; name: string }>
  >;
  lockedCleanlyRef: MutableRef<boolean>;
  setAccounts: (next: AccountRuntimeState[]) => void;
  setCustomThemes: (next: Record<string, CustomThemeEntry>) => void;
  setPrefs: (next: DesktopPreferences) => void;
  setInspectorOpen: (v: boolean) => void;
  setMetaContacts: (next: MetaContact[]) => void;
  setShowOnboarding: (v: boolean) => void;
  setMediaState: (next: MediaState | ((cur: MediaState) => MediaState)) => void;
  setShowMediaStage: (v: boolean) => void;
  setHotkeyStatus: (next: HotkeyStatus) => void;
  setP2pStates: (fn: () => Map<string, P2pOfferState>) => void;
  setMessagesByConv: (fn: (prev: Map<string, CachedMessage[]>) => Map<string, CachedMessage[]>) => void;
  setAvatarUrls: (fn: (prev: Map<string, string>) => Map<string, string>) => void;
  setCustomEmojisByAcc: (fn: (prev: Map<string, Map<string, string>>) => Map<string, Map<string, string>>) => void;
  setSlashCommands?: (next: import("../types").SlashCommandItem[]) => void;
  setRemoteActivities: (fn: (prev: Map<string, RemoteActivity>) => Map<string, RemoteActivity>) => void;
  setIncomingCall: (next: IncomingCallInfo | null) => void;
  setFpModal: (next: FingerprintModalState | null) => void;
  setStreamPopoutIdentities: (next: string[]) => void;
  clearPeerVerified: (accountKey: string, userId: string) => void;
  handleSendTo: (accountKey: string, channelId: string, text: string) => Promise<void>;
  queuePopoutSync: (accountKey: string, channelId: string) => void;
  refreshServerIcon: (accountKey: string, acc: AccountRuntimeState) => void;
  showToast: (msg: string) => void;
  updatePrefs: (patch: Partial<DesktopPreferences>) => void;
}

export function useAccountSession(p: UseAccountSessionParams): void {
  const {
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
    popoutHandlersRef,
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
  } = p;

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
      } else if (next.status === "connecting") {
        setShowMediaStage(true);
      }
    });

    const hotkey = new HotkeyService({
      onPttMicChange: (enabled, pressed) => {
        setMediaState((cur) => ({ ...cur, pttPressed: pressed }));
        const mediaCur = mediaRef.current;
        if (mediaCur?.getState().status === "connected") {
          if (mediaCur.isNativeAudioActive()) {
            mediaCur.syncNativePttPressed(pressed);
          } else {
            void mediaCur.setMicEnabled(enabled).catch(() => {});
          }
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
      const dm = acc?.dms.find(
        (d) =>
          d.dm_id.toLowerCase() === offer.dmId.toLowerCase() ||
          d.channel_id.toLowerCase() === offer.dmId.toLowerCase(),
      );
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
            .then((map) => {
              if (!cancelled) setCustomEmojisByAcc((prev) => new Map(prev).set(ev.accountKey, map));
            });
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
            .then((map) => {
              if (!cancelled) setCustomEmojisByAcc((prev) => new Map(prev).set(ev.accountKey, map));
            });
        }
      } else if (ev.type === "bot_commands_updated") {
        const curConv = activeConvRef.current;
        if (
          setSlashCommands &&
          curConv &&
          curConv.accountKey === ev.accountKey &&
          (!ev.channelId || curConv.channelId.toLowerCase() === ev.channelId.toLowerCase())
        ) {
          const acc = manager.getAccount(ev.accountKey);
          if (acc) {
            void fetchChannelCommands(acc, curConv.channelId).then((cmds) => {
              if (!cancelled) setSlashCommands(cmds);
            });
          }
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
              (uname && bodyLower.includes(`@${uname}`)) || (dname && bodyLower.includes(`@${dname}`)),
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
          ms.mode === "dm_call" && ms.status !== "idle" && callIdNorm && normId(ms.callId) === callIdNorm,
        );

        if (etype === "dm_call_ring" && acc && callId && dmId && normId(initiatorId) !== selfIdNorm) {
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
            hostApiBaseUrl:
              typeof ev.payload.host_api_base_url === "string" ? ev.payload.host_api_base_url : undefined,
          });
          playCue(prefsRef.current, "ring");
          void maybeNotify(prefsRef.current, "call", friend?.display_name || handle, "Incoming call");
        } else if (etype === "dm_call_accept" && incMatches) {
          setIncomingCall(null);
        } else if (etype === "dm_call_end" || etype === "dm_call_timeout") {
          if (incMatches) setIncomingCall(null);
          if (activeMatches) {
            void mediaRef.current?.disconnect().catch(() => {});
            setShowMediaStage(false);
          }
        } else if (etype === "dm_call_decline") {
          const isGroup = Boolean(ev.payload.is_group || inc?.isGroup);
          const actorNorm = normId(ev.payload.actor_id);
          const shouldEnd =
            !isGroup || Boolean(ev.payload.ended) || (selfIdNorm !== "" && actorNorm === selfIdNorm);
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
    let unlistenPopoutEdit: (() => void) | undefined;
    let unlistenPopoutDelete: (() => void) | undefined;
    let unlistenPopoutLoadOlder: (() => void) | undefined;
    let unlistenPopoutPreview: (() => void) | undefined;
    let unlistenPopoutSave: (() => void) | undefined;
    let unlistenPopoutFile: (() => void) | undefined;
    let unlistenPopoutAction: (() => void) | undefined;
    let unlistenTrayPresence: (() => void) | undefined;
    let unlistenUiModeToggle: (() => void) | undefined;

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
      if (popoutHandlersRef?.current) {
        popoutHandlersRef.current.onPopoutReady(ev.payload.accountKey, ev.payload.channelId);
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutReady = fn;
    });

    void listen<{ accountKey: string; channelId: string; text: string; replyToId?: string | null }>(
      "popout-send-verified",
      (ev) => {
        const p = ev.payload;
        const call = popoutHandlersRef?.current
          ? popoutHandlersRef.current.onPopoutSend(p.accountKey, p.channelId, p.text, p.replyToId)
          : handleSendTo(p.accountKey, p.channelId, p.text);
        void call.catch((err) => {
          showToast(err instanceof Error ? err.message : String(err));
        });
      },
    ).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutSend = fn;
    });

    void listen<{ accountKey: string; channelId: string; messageId: string; text: string }>(
      "popout-edit-verified",
      (ev) => {
        const p = ev.payload;
        void popoutHandlersRef?.current
          ?.onPopoutEdit(p.accountKey, p.channelId, p.messageId, p.text)
          .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
      },
    ).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutEdit = fn;
    });

    void listen<{ accountKey: string; channelId: string; messageId: string }>(
      "popout-delete-verified",
      (ev) => {
        const p = ev.payload;
        void popoutHandlersRef?.current
          ?.onPopoutDelete(p.accountKey, p.channelId, p.messageId)
          .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
      },
    ).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutDelete = fn;
    });

    void listen<{ accountKey: string; channelId: string }>(
      "popout-load-older-verified",
      (ev) => {
        void popoutHandlersRef?.current
          ?.onPopoutLoadOlder(ev.payload.accountKey, ev.payload.channelId)
          .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
      },
    ).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutLoadOlder = fn;
    });

    void listen<{ accountKey: string; channelId: string; attachmentId: string }>(
      "popout-preview-request-verified",
      (ev) => {
        popoutHandlersRef?.current?.onPopoutRequestPreview(
          ev.payload.accountKey,
          ev.payload.channelId,
          ev.payload.attachmentId,
        );
      },
    ).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutPreview = fn;
    });

    void listen<{ accountKey: string; channelId: string; attachmentId: string; saveToken: string }>(
      "popout-save-attachment-verified",
      (ev) => {
        void popoutHandlersRef?.current
          ?.onPopoutSaveAttachment(
            ev.payload.accountKey,
            ev.payload.channelId,
            ev.payload.attachmentId,
            ev.payload.saveToken,
          )
          .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
      },
    ).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutSave = fn;
    });

    void listen<{
      accountKey: string;
      channelId: string;
      mode: "encrypted" | "p2p";
      picked: PopoutPickedFilePayload;
    }>("popout-file-picked-verified", (ev) => {
      void popoutHandlersRef?.current
        ?.onPopoutFilePicked(
          ev.payload.accountKey,
          ev.payload.channelId,
          ev.payload.mode,
          ev.payload.picked,
        )
        .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutFile = fn;
    });

    void listen<{ accountKey: string; channelId: string; kind: string; action: string }>(
      "popout-action-verified",
      (ev) => {
        popoutHandlersRef?.current?.onPopoutAction(
          ev.payload.accountKey,
          ev.payload.channelId,
          ev.payload.kind,
          ev.payload.action,
        );
      },
    ).then((fn) => {
      if (cancelled) fn();
      else unlistenPopoutAction = fn;
    });

    void listen<PresenceStatus>("tray-presence", (ev) => {
      void manager.setGlobalPresence(ev.payload, true);
      updatePrefs({ global_presence: ev.payload });
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenTrayPresence = fn;
    });

    void listen("ui-mode-toggle-requested", () => {
      popoutHandlersRef?.current?.onToggleUiModeRequested?.();
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenUiModeToggle = fn;
    });

    void (async () => {
      const rawPrefs = await storeLoadPreferences().catch(() => ({ ...DEFAULT_PREFERENCES }));
      if (cancelled) return;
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
        Boolean(globalThis.localStorage?.getItem("campfire_desktop_custom_themes")) ||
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
        if (cancelled) return;
      }
      setCustomThemes(nextCustomThemes);
      setActiveAudioProcessingPrefs(loadedPrefs.audio_processing);
      setPrefs(loadedPrefs);
      prefsRef.current = loadedPrefs;
      setInspectorOpen(loadedPrefs.show_inspector);
      popoutHandlersRef?.current?.onLoadedPrefsUiMode?.(loadedPrefs.ui_mode);
      // Opt-in startup update check (strictly off by default — zero phone-home unless user opted in).
      if (loadedPrefs.auto_check_updates === true) {
        void (async () => {
          let currentVersion = "0.1.0";
          try {
            const { getVersion } = await import("@tauri-apps/api/app");
            currentVersion = (await getVersion()) || currentVersion;
          } catch {
            // fallback
          }
          const res = await invoke<{
            status: string;
            latest_version: string | null;
            verified_signature: boolean;
          }>("updater_check_update", { manifestUrl: null, currentVersion });
          if (
            !cancelled &&
            res?.status === "update_available" &&
            res.verified_signature &&
            res.latest_version
          ) {
            showToast(`Verified update available: v${res.latest_version} (see Settings → About).`);
          }
        })().catch(() => {});
      }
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
      unlistenPopoutEdit?.();
      unlistenPopoutDelete?.();
      unlistenPopoutLoadOlder?.();
      unlistenPopoutPreview?.();
      unlistenPopoutSave?.();
      unlistenPopoutFile?.();
      unlistenPopoutAction?.();
      unlistenTrayPresence?.();
      unlistenUiModeToggle?.();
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
}
