import { useCallback, useEffect, useRef } from "preact/hooks";
import type { MutableRef } from "preact/hooks";
import { b64Decode, hexEncode, PortableTofuMismatchError } from "@campfire/sdk/browser";
import { readApprovedImageBytes, releaseApprovedFileToken } from "../sdk/tauriAdapters";
import { formatSafetyCode } from "../components/FingerprintModal";
import type { FingerprintModalState } from "../components/AppModals";
import { friendlySettingsError } from "../components/settings/settingsHelpers";
import type { AccountManager, AccountRuntimeState } from "../services/accountManager";
import type { AvatarCache } from "../services/avatarCache";
import {
  fetchChannelCommands,
  fetchDecryptedTraces,
  fetchHearthStatus,
} from "../services/desktopFeatures";
import type { EmojiCache } from "../services/emojiCache";
import { isAllowedImageMagic, type AttachmentCache } from "../services/fileTransfer";
import type { LiveKitJsMediaTransport } from "../services/mediaTransport";
import type { P2pTransferManager } from "../services/p2pTransfer";
import { storeListMessages, storeUpsertMessages } from "../sdk/storeClient";
import type {
  AttachmentMeta,
  CachedMessage,
  ChannelTraceView,
  ConversationRef,
  HistoryPageMeta,
  MediaState,
  MessageBodyData,
  SlashCommandItem,
} from "../types";
import type { HearthStatus } from "@campfire/sdk/browser";
import { convKey } from "./usePopoutController";

export interface MemberEntry {
  userId: string;
  name: string;
  username?: string;
  role: string;
  presence: string;
  isBot?: boolean;
}

export function useConversationController(params: {
  managerRef: MutableRef<AccountManager | null>;
  p2pRef?: MutableRef<P2pTransferManager | null>;
  mediaRef: MutableRef<LiveKitJsMediaTransport | null>;
  mediaStateRef: MutableRef<MediaState>;
  attachmentCacheRef: MutableRef<AttachmentCache>;
  avatarCacheRef: MutableRef<AvatarCache>;
  emojiCacheRef: MutableRef<EmojiCache>;
  serverIconsRef: MutableRef<Map<string, string>>;
  messagesByConvRef: MutableRef<Map<string, CachedMessage[]>>;
  activeConv: ConversationRef | null;
  setActiveConv: (next: ConversationRef | null | ((cur: ConversationRef | null) => ConversationRef | null)) => void;
  setActiveView: (next: string | ((cur: string) => string)) => void;
  setAccounts: (next: AccountRuntimeState[] | ((prev: AccountRuntimeState[]) => AccountRuntimeState[])) => void;
  setServerIcons: (fn: (prev: Map<string, string>) => Map<string, string>) => void;
  setMessagesByConv: (fn: (prev: Map<string, CachedMessage[]>) => Map<string, CachedMessage[]>) => void;
  setHistoryMetaByConv: (fn: (prev: Map<string, HistoryPageMeta>) => Map<string, HistoryPageMeta>) => void;
  setPreviewUrls: (fn: (prev: Map<string, string>) => Map<string, string>) => void;
  setAvatarUrls: (fn: (prev: Map<string, string>) => Map<string, string>) => void;
  setCustomEmojisByAcc: (fn: (prev: Map<string, Map<string, string>>) => Map<string, Map<string, string>>) => void;
  setSlashCommands: (next: SlashCommandItem[]) => void;
  setTraces: (next: ChannelTraceView[]) => void;
  setAccountHearthStatus: (accountKey: string, next: HearthStatus | null) => void;
  deleteAccountHearthStatus: (accountKey: string) => void;
  setMembers: (next: MemberEntry[]) => void;
  setUploadingAttachment: (v: boolean) => void;
  setShowMediaStage: (v: boolean) => void;
  setSidebarOpen: (v: boolean) => void;
  setFpModal: (next: FingerprintModalState | null) => void;
  queuePopoutSync: (accountKey: string, channelId: string) => void;
  clearPeerVerified: (accountKey: string, userId: string) => void;
  showToast: (msg: string) => void;
}) {
  const {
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
    setAccountHearthStatus,
    deleteAccountHearthStatus,
    setMembers,
    setUploadingAttachment,
    setShowMediaStage,
    setSidebarOpen,
    setFpModal,
    queuePopoutSync,
    clearPeerVerified,
    showToast,
  } = params;

  const inflightPreviewsRef = useRef<Set<string>>(new Set());
  const failedPreviewsRef = useRef<Set<string>>(new Set());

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
      const dm = acc.dms.find((d) => d.channel_id === channelId);
      if (dm && !dm.is_group && !manager.hasActiveDmRatchet(accountKey, channelId)) {
        await manager.ensureDmRatchetSession(accountKey, channelId, dm.peer_id ?? undefined).catch(() => {});
      }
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
    [managerRef, queuePopoutSync, setMessagesByConv],
  );

  const handleAttachDroppedToken = useCallback(
    async (dto: { token: string; filename: string; size_bytes: number; mime_guess?: string; header_b64?: string }) => {
      if (!activeConv) return;
      const manager = managerRef.current;
      const acc = manager?.getAccount(activeConv.accountKey);
      if (!manager || !acc) return;
      setUploadingAttachment(true);
      let handedToP2p = false;
      try {
        const cap = acc.payload.max_upload_bytes ?? 25 * 1024 * 1024;
        if (dto.size_bytes > cap) {
          if (activeConv.kind === "dm" && activeConv.peerUserId && p2pRef?.current) {
            const epoch = acc.client.getLatestChannelCek(activeConv.channelId)?.epoch ?? 1;
            const dm = acc.dms.find((d) => d.channel_id === activeConv.channelId);
            handedToP2p = true;
            await p2pRef.current.sendFileDirectFromToken(
              acc,
              dm?.dm_id ?? activeConv.channelId,
              activeConv.peerUserId,
              epoch,
              dto,
            );
            showToast(`Started direct P2P transfer: ${dto.filename}`);
            return;
          }
          showToast(
            `File "${dto.filename}" exceeds the server upload cap. Direct P2P is available in 1:1 DMs.`,
          );
          return;
        }
        let headerMime: string | null = null;
        if (dto.header_b64) {
          try {
            headerMime = isAllowedImageMagic(b64Decode(dto.header_b64));
          } catch {
            headerMime = null;
          }
        }
        const res =
          headerMime && dto.size_bytes <= cap
            ? await (async () => {
                const rawBytes = await readApprovedImageBytes(dto.token, cap);
                const imgFile = new File([rawBytes.slice()], dto.filename, {
                  type: headerMime || dto.mime_guess || "application/octet-stream",
                });
                return attachmentCacheRef.current.uploadEncryptedAttachment(
                  acc,
                  activeConv.channelId,
                  imgFile,
                );
              })()
            : await attachmentCacheRef.current.uploadEncryptedAttachmentFromToken(
                acc,
                activeConv.channelId,
                {
                  token: dto.token,
                  filename: dto.filename,
                  size_bytes: dto.size_bytes,
                  mime_guess: dto.mime_guess || "application/octet-stream",
                  header_b64: dto.header_b64 || "",
                },
              );
        if (res.suggestP2p) {
          showToast(
            `File "${dto.filename}" exceeds the server upload cap. Attach via picker in a 1:1 DM for direct P2P transfer.`,
          );
          return;
        }
        if (res.meta) {
          await handleSendTo(activeConv.accountKey, activeConv.channelId, "", null, [res.meta]);
          showToast(`Sent encrypted file: ${res.meta.filename}`);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      } finally {
        if (!handedToP2p) {
          await releaseApprovedFileToken(dto.token);
        }
        setUploadingAttachment(false);
      }
    },
    [activeConv, attachmentCacheRef, handleSendTo, managerRef, p2pRef, setUploadingAttachment, showToast],
  );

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
    [managerRef, queuePopoutSync, setHistoryMetaByConv, setMessagesByConv],
  );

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
      if (!cancelled) setAccountHearthStatus(activeConv.accountKey, status);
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
              username: m.username,
              role: m.role,
              presence: acc.friends.find((f) => f.peer_user_id === m.user_id)?.presence ?? "offline",
              isBot: Boolean(m.is_bot),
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
          username: p.handle,
          role: p.id === acc.payload.user_id ? "you" : "member",
          presence: acc.friends.find((f) => f.peer_user_id === p.id)?.presence ?? "offline",
          isBot: Boolean((p as { is_bot?: boolean }).is_bot),
        })),
      );
    } else {
      setMembers(
        acc.friends
          .filter(
            (f): f is typeof f & { peer_user_id: string } =>
              Boolean(f.peer_user_id) && f.peer_user_id === activeConv.peerUserId,
          )
          .map((f) => ({
            userId: f.peer_user_id,
            name: f.display_name || f.peer_handle,
            username: f.peer_handle,
            role: "peer",
            presence: f.presence ?? "offline",
            isBot: false,
          })),
      );
    }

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
  }, [activeConv?.accountKey, activeConv?.channelId, setAccountHearthStatus]);

  const openPeerFingerprint = useCallback(
    async (accountKey: string, userId: string, peerName: string, channelId?: string) => {
      const manager = managerRef.current;
      const acc = manager?.getAccount(accountKey);
      if (!manager || !acc) {
        showToast("Account is not connected.");
        return;
      }
      try {
        const dm = channelId
          ? acc.dms.find((d) => d.channel_id === channelId)
          : acc.dms.find((d) => !d.is_group && d.peer_id === userId);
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
    [clearPeerVerified, managerRef, setFpModal, showToast],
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
    [managerRef, setFpModal, showToast],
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
      deleteAccountHearthStatus(deletedKey);
      if (manager) {
        await manager.removeAccount(deletedKey, { skipLogout: true });
        const remaining = manager.getAccounts();
        setAccounts(remaining);
        setActiveView((cur) => (cur === deletedKey ? (remaining[0]?.accountKey ?? "home") : cur));
      } else {
        setAccounts((prev) => prev.filter((a) => a.accountKey !== deletedKey));
        setActiveView((cur) => (cur === deletedKey ? "home" : cur));
      }
    },
    [deleteAccountHearthStatus, managerRef, mediaRef, mediaStateRef, serverIconsRef, setAccounts, setActiveConv, setActiveView, setMessagesByConv, setServerIcons, setShowMediaStage],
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
    [activeConv, attachmentCacheRef, managerRef, setPreviewUrls],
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
    [managerRef, setActiveConv, setShowMediaStage, setSidebarOpen, showToast],
  );

  return {
    handleSendTo,
    handleAttachDroppedToken,
    reloadMessagesFromServer,
    openPeerFingerprint,
    openServerFingerprint,
    handleAccountDeleted,
    handleRequestPreview,
    handleStartDm,
    getConversationKey: convKey,
  };
}
