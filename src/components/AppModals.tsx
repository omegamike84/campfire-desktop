import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, type MutableRef } from "preact/hooks";
import type { DmThread } from "@campfire/sdk/browser";
import type { AccountManager, AccountRuntimeState } from "../services/accountManager";
import {
  uploadArchiveMessages,
  type ArchiveImportProgress,
  type ArchiveParseResult,
} from "../services/archiveImporter";
import type { AvatarCache } from "../services/avatarCache";
import { createEncryptedPoll } from "../services/desktopFeatures";
import type { EmojiCache } from "../services/emojiCache";
import type { AttachmentCache } from "../services/fileTransfer";
import type { HotkeyStatus } from "../services/hotkeyService";
import type { LiveKitJsMediaTransport, MediaDeviceListDto } from "../services/mediaTransport";
import type { SteamPresenceService } from "../services/steamPresence";
import {
  storeListMetaContacts,
  storeLock,
  storeUpsertMessages,
  storeUpsertMetaContact,
} from "../sdk/storeClient";
import type { CustomThemeEntry } from "../themes";
import {
  INITIAL_MEDIA_STATE,
  type AttachmentMeta,
  type CachedMessage,
  type ChannelTraceView,
  type ConversationRef,
  type DesktopPreferences,
  type HistoryPageMeta,
  type IncomingCallInfo,
  type KeystoreStatus,
  type MediaState,
  type MessageBodyData,
  type MetaContact,
  type RemoteActivity,
  type SearchHit,
  type UiMode,
} from "../types";
import { ArchiveImportModal } from "./ArchiveImportModal";
import { FingerprintModal } from "./FingerprintModal";
import { GroupDmModal } from "./GroupDmModal";
import { ImageLightbox } from "./ImageLightbox";
import { IncomingCallModal } from "./IncomingCallModal";
import { LazyModal } from "./LazyModal";
import { MetaContactModal } from "./MetaContactModal";
import { PollModal } from "./PollModal";
import { convKey, emitStreamPopoutSync } from "../hooks/usePopoutController";

const loadSettingsModal = () => import("./SettingsModal").then((m) => m.SettingsModal);
const loadAdminModal = () => import("./AdminModal").then((m) => m.AdminModal);

function peerKey(accountKey: string, userId: string): string {
  return `${accountKey}::${userId}`;
}

export interface FingerprintModalState {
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
}

interface AppModalsProps {
  prefs: DesktopPreferences;
  prefsRef: MutableRef<DesktopPreferences>;
  customThemes: Record<string, CustomThemeEntry>;
  setCustomThemes: (fn: (prev: Record<string, CustomThemeEntry>) => Record<string, CustomThemeEntry>) => void;
  updatePrefs: (patch: Partial<DesktopPreferences>) => void;
  onSwitchUiMode?: (mode: UiMode) => void;
  accounts: AccountRuntimeState[];
  setAccounts: (next: AccountRuntimeState[]) => void;
  activeAccount: AccountRuntimeState | undefined;
  sidebarAccount: AccountRuntimeState | undefined;
  activeConv: ConversationRef | null;
  setActiveConv: (next: ConversationRef | null | ((cur: ConversationRef | null) => ConversationRef | null)) => void;
  activeConvRef: MutableRef<ConversationRef | null>;
  setActiveView: (next: string | ((cur: string) => string)) => void;
  userRole: string | undefined;
  mediaDevices: MediaDeviceListDto;
  hotkeyStatus: HotkeyStatus;
  refreshMediaDevices: () => void;
  managerRef: MutableRef<AccountManager | null>;
  mediaRef: MutableRef<LiveKitJsMediaTransport | null>;
  mediaStateRef: MutableRef<MediaState>;
  steamRef: MutableRef<SteamPresenceService | null>;
  attachmentCacheRef: MutableRef<AttachmentCache>;
  avatarCacheRef: MutableRef<AvatarCache>;
  emojiCacheRef: MutableRef<EmojiCache>;
  serverIconsRef: MutableRef<Map<string, string>>;
  activeStreamPopoutsRef: MutableRef<
    Map<string, { accountKey: string; channelId: string; identity: string; name: string }>
  >;
  lockedCleanlyRef: MutableRef<boolean>;
  setStreamPopoutIdentities: (next: string[]) => void;
  setServerIcons: (fn: (prev: Map<string, string>) => Map<string, string>) => void;
  setMessagesByConv: (fn: (prev: Map<string, CachedMessage[]>) => Map<string, CachedMessage[]>) => void;
  setHistoryMetaByConv: (fn: (prev: Map<string, HistoryPageMeta>) => Map<string, HistoryPageMeta>) => void;
  setPreviewUrls: (fn: (prev: Map<string, string>) => Map<string, string>) => void;
  setAvatarUrls: (fn: (prev: Map<string, string>) => Map<string, string>) => void;
  avatarUrls: Map<string, string>;
  setCustomEmojisByAcc: (fn: (prev: Map<string, Map<string, string>>) => Map<string, Map<string, string>>) => void;
  setMetaContacts: (next: MetaContact[]) => void;
  setTraces: (next: ChannelTraceView[]) => void;
  setSearchHits: (next: SearchHit[]) => void;
  setMembers: (next: Array<{ userId: string; name: string; username?: string; role: string; presence: string; isBot?: boolean }>) => void;
  setRemoteActivities: (next: Map<string, RemoteActivity>) => void;
  setShowMediaStage: (v: boolean) => void;
  setMediaState: (s: MediaState) => void;
  setKeystore: (st: KeystoreStatus) => void;
  showSettings: boolean;
  setShowSettings: (v: boolean) => void;
  showAdmin: boolean;
  setShowAdmin: (v: boolean) => void;
  showOnboarding: boolean;
  setShowOnboarding: (v: boolean) => void;
  showGroupDm: boolean;
  setShowGroupDm: (v: boolean) => void;
  manageGroupDm: { accountKey: string; dm: DmThread } | null;
  setManageGroupDm: (v: { accountKey: string; dm: DmThread } | null) => void;
  showMetaContact: boolean;
  setShowMetaContact: (v: boolean) => void;
  metaContactSeed?: {
    accountKey: string;
    peerUserId: string;
    handle: string;
    displayName: string;
  } | null;
  setMetaContactSeed?: (
    v: {
      accountKey: string;
      peerUserId: string;
      handle: string;
      displayName: string;
    } | null,
  ) => void;
  showPollModal: boolean;
  setShowPollModal: (v: boolean) => void;
  showArchiveModal: boolean;
  setShowArchiveModal: (v: boolean) => void;
  lightbox: { src: string; meta: AttachmentMeta } | null;
  setLightbox: (v: { src: string; meta: AttachmentMeta } | null) => void;
  fpModal: FingerprintModalState | null;
  setFpModal: (v: FingerprintModalState | null) => void;
  incomingCall: IncomingCallInfo | null;
  setIncomingCall: (v: IncomingCallInfo | null) => void;
  handleAcceptIncomingCall: (asVideo: boolean) => void;
  handleDeclineIncomingCall: () => void;
  handleAccountDeleted: (accountKey: string) => Promise<void>;
  openServerFingerprint: (accountKey: string) => Promise<void>;
  refreshServerIcon: (accountKey: string, acc: AccountRuntimeState) => void;
  reloadMessagesFromServer: (accountKey: string, channelId: string) => Promise<void>;
  queuePopoutSync: (accountKey: string, channelId: string) => void;
  clearPeerVerified: (accountKey: string, userId: string) => void;
  showToast: (msg: string) => void;
}

export function AppModals(p: AppModalsProps) {
  const {
    prefs, prefsRef, customThemes, setCustomThemes, updatePrefs, onSwitchUiMode, accounts, setAccounts,
    activeAccount, sidebarAccount, activeConv, setActiveConv, activeConvRef, setActiveView,
    userRole, mediaDevices, hotkeyStatus, refreshMediaDevices, managerRef, mediaRef,
    mediaStateRef, steamRef, attachmentCacheRef, avatarCacheRef, emojiCacheRef, serverIconsRef,
    activeStreamPopoutsRef, lockedCleanlyRef, setStreamPopoutIdentities, setServerIcons,
    setMessagesByConv, setHistoryMetaByConv, setPreviewUrls, setAvatarUrls, avatarUrls, setCustomEmojisByAcc,
    setMetaContacts, setTraces, setSearchHits, setMembers, setRemoteActivities, setShowMediaStage,
    setMediaState, setKeystore, showSettings, setShowSettings, showAdmin, setShowAdmin,
    setShowOnboarding, showGroupDm, setShowGroupDm, manageGroupDm, setManageGroupDm,
    showMetaContact, setShowMetaContact, metaContactSeed, setMetaContactSeed, showPollModal, setShowPollModal, showArchiveModal,
    setShowArchiveModal, lightbox, setLightbox, fpModal, setFpModal, incomingCall,
    setIncomingCall, handleAcceptIncomingCall, handleDeclineIncomingCall, handleAccountDeleted,
    openServerFingerprint, refreshServerIcon, reloadMessagesFromServer, queuePopoutSync,
    clearPeerVerified, showToast,
  } = p;

  const lockKeystoreNow = () => {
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
    setMessagesByConv(() => new Map());
    setHistoryMetaByConv(() => new Map());
    setPreviewUrls(() => new Map());
    setAvatarUrls(() => new Map());
    setCustomEmojisByAcc(() => new Map());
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
    setServerIcons(() => new Map());
    void storeLock()
      .then((st) => setKeystore(st))
      .catch((err) => {
        lockedCleanlyRef.current = false;
        showToast(err instanceof Error ? err.message : String(err));
      });
  };
  const lockKeystoreRef = useRef(lockKeystoreNow);
  lockKeystoreRef.current = lockKeystoreNow;

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    let timer: number | null = null;
    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
    void listen<boolean>("main-window-visibility", (ev) => {
      if (ev.payload) {
        clearTimer();
        return;
      }
      clearTimer();
      const minutes = Number(prefsRef.current.auto_lock_tray_minutes ?? 0);
      if (minutes > 0) {
        timer = window.setTimeout(() => {
          timer = null;
          if (Number(prefsRef.current.auto_lock_tray_minutes ?? 0) <= 0) return;
          lockKeystoreRef.current();
        }, minutes * 60_000);
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      clearTimer();
      unlisten?.();
    };
  }, [prefsRef]);

  return (
    <>
      {showSettings && (
        <LazyModal
          loader={loadSettingsModal}
          label="Loading Settings…"
          onClose={() => setShowSettings(false)}
          componentProps={{
            prefs,
            customThemes,
            accounts,
            activeAccount,
            devices: mediaDevices,
            hotkeyStatus,
            currentSteamActivity: steamRef.current?.getLastActivity() ?? null,
            onRefreshDevices: refreshMediaDevices,
            onUpdatePrefs: (patch: Partial<DesktopPreferences>) => {
              updatePrefs(patch);
              const nextInput = patch.audio_input ?? patch.input_device;
              if (nextInput !== undefined) {
                void mediaRef.current?.switchInputDevice(nextInput).catch(() => {});
              }
              const nextOutput = patch.audio_output ?? patch.output_device;
              if (nextOutput !== undefined) {
                void mediaRef.current?.switchOutputDevice(nextOutput).catch(() => {});
              }
              if (patch.video_device !== undefined) {
                void mediaRef.current?.switchVideoDevice(patch.video_device).catch(() => {});
              }
            },
            onSwitchUiMode,
            onSaveCustomTheme: (entry: CustomThemeEntry) => {
              setCustomThemes((prev) => {
                const next = { ...prev, [entry.id]: entry };
                const serializable: Record<string, { name: string; tokens: Record<string, string> }> = {};
                for (const [id, item] of Object.entries(next)) {
                  serializable[id] = { name: item.name, tokens: item.tokens };
                }
                updatePrefs({ custom_themes: serializable });
                return next;
              });
            },
            onDeleteCustomTheme: (id: string) => {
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
            },
            onAccountRefresh: async (accountKey?: string) => {
              const targetKey = accountKey ?? activeAccount?.accountKey;
              if (!targetKey || !managerRef.current) return;
              await managerRef.current.refreshDirectoryState(targetKey);
            },
            onAccountDeleted: handleAccountDeleted,
            onSignOutDevice: async (ak: string) => {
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
              setHistoryMetaByConv((prev) => {
                const next = new Map(prev);
                const prefix = `${ak}::`;
                for (const k of [...next.keys()]) {
                  if (k.startsWith(prefix)) next.delete(k);
                }
                return next;
              });
              setAvatarUrls((prev) => {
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
            },
            onReconnectAccount: () => {
              setShowSettings(false);
              setShowOnboarding(true);
            },
            onAvatarChanged: (ak: string, userId: string) => {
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
            },
            onOpenFingerprint: (accountKey?: string) => {
              const target = accounts.find((a) => a.accountKey === accountKey) ?? activeAccount;
              if (!target) return;
              setShowSettings(false);
              void openServerFingerprint(target.accountKey);
            },
            onShowToast: (msg: string) => showToast(msg),
            onLockKeystore: lockKeystoreNow,
            onClose: () => setShowSettings(false),
          }}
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
        <LazyModal
          loader={loadAdminModal}
          label="Loading Server Admin…"
          onClose={() => setShowAdmin(false)}
          componentProps={{
            serverName: sidebarAccount.payload.server_name,
            role: userRole || "member",
            client: sidebarAccount.client,
            channels: sidebarAccount.channels,
            currentUserId: sidebarAccount.payload.user_id,
            onOpenArchiveImport: (channelId?: string) => {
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
            },
            onChannelsChanged: () => {
              void managerRef.current?.refreshDirectoryState(sidebarAccount.accountKey);
            },
            onAssetsChanged: () => {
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
            },
            onShowToast: (msg: string) => showToast(msg),
            onClose: () => setShowAdmin(false),
          }}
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
        let seedFriend: { accountKey: string; peerUserId: string; handle: string; displayName: string } | null =
          metaContactSeed ?? null;
        if (!seedFriend) {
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
                setMetaContactSeed?.(null);
              });
            }}
            onClose={() => {
              setShowMetaContact(false);
              setMetaContactSeed?.(null);
            }}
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
              next.set(k, [...(next.get(k) ?? []), cached]);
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
                    if (!fpModal.serverUrl) throw new Error("Server URL unavailable for re-pinning.");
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
                  if (!fpModal.deviceId) throw new Error("Device ID unavailable for re-pinning.");
                  const targetAcc = manager.getAccount(fpModal.accountKey!);
                  if (!targetAcc) throw new Error("Account disconnected.");
                  await manager
                    .getOriginTofuStore(targetAcc.payload.server_url)
                    .repinKey(`device:${fpModal.deviceId.toLowerCase()}`, fpModal.rawFingerprint!);
                  if (fpModal.userId) clearPeerVerified(fpModal.accountKey!, fpModal.userId);
                  showToast(`Re-pinned key for ${fpModal.peerName}. Please re-verify.`);
                }
              : undefined
          }
          onClose={() => setFpModal(null)}
        />
      )}
    </>
  );
}
