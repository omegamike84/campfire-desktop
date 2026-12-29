import { useCallback } from "preact/hooks";
import type { MutableRef } from "preact/hooks";
import type { AccountManager, AccountRuntimeState } from "../services/accountManager";
import { addEncryptedReaction } from "../services/desktopFeatures";
import type { AttachmentCache } from "../services/fileTransfer";
import type { P2pTransferManager } from "../services/p2pTransfer";
import { storeDeleteCachedMessage, storeUpsertMessages } from "../sdk/storeClient";
import type {
  AttachmentMeta,
  CachedMessage,
  ConversationRef,
  HistoryPageMeta,
  MessageBodyData,
  PollView,
} from "../types";
import { convKey } from "./usePopoutController";

export function useChatActions(params: {
  activeConv: ConversationRef | null;
  activeAccount: AccountRuntimeState | undefined;
  messagesByConv: Map<string, CachedMessage[]>;
  historyMetaByConv: Map<string, HistoryPageMeta>;
  managerRef: MutableRef<AccountManager | null>;
  attachmentCacheRef: MutableRef<AttachmentCache>;
  p2pRef: MutableRef<P2pTransferManager | null>;
  setMessagesByConv: (fn: (prev: Map<string, CachedMessage[]>) => Map<string, CachedMessage[]>) => void;
  setHistoryMetaByConv: (fn: (prev: Map<string, HistoryPageMeta>) => Map<string, HistoryPageMeta>) => void;
  setUploadingAttachment: (v: boolean) => void;
  handleSendTo: (
    accountKey: string,
    channelId: string,
    text: string,
    replyToId?: string | null,
    attachments?: AttachmentMeta[],
  ) => Promise<void>;
  reloadMessagesFromServer: (
    accountKey: string,
    channelId: string,
    before?: { id?: string | null; createdAt?: string | null },
  ) => Promise<void>;
  queuePopoutSync: (accountKey: string, channelId: string) => void;
  showToast: (msg: string) => void;
}) {
  const {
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
  } = params;

  const handleEdit = useCallback(
    async (msgId: string, newText: string) => {
      const manager = managerRef.current;
      if (!manager || !activeConv || !activeAccount) return;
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
          next.set(k, (next.get(k) ?? []).map((m) => (m.message_id === msgId ? updated : m)));
          return next;
        });
        queuePopoutSync(activeConv.accountKey, activeConv.channelId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
        throw err;
      }
    },
    [activeAccount, activeConv, managerRef, messagesByConv, queuePopoutSync, setMessagesByConv, showToast],
  );

  const handleDelete = useCallback(
    async (msgId: string) => {
      if (!activeConv || !activeAccount) return;
      try {
        await activeAccount.client.deleteMessage(activeConv.channelId, msgId);
        await storeDeleteCachedMessage(activeConv.accountKey, activeConv.channelId, msgId);
        const k = convKey(activeConv.accountKey, activeConv.channelId);
        setMessagesByConv((prev) => {
          const next = new Map(prev);
          next.set(k, (next.get(k) ?? []).filter((m) => m.message_id !== msgId));
          return next;
        });
        queuePopoutSync(activeConv.accountKey, activeConv.channelId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [activeAccount, activeConv, queuePopoutSync, setMessagesByConv, showToast],
  );

  const handleLoadOlder = useCallback(async () => {
    if (!activeConv) return;
    const k = convKey(activeConv.accountKey, activeConv.channelId);
    const meta = historyMetaByConv.get(k);
    setHistoryMetaByConv((prev) => {
      const cur = prev.get(k);
      return cur ? new Map(prev).set(k, { ...cur, loadingOlder: true }) : prev;
    });
    try {
      await reloadMessagesFromServer(activeConv.accountKey, activeConv.channelId, {
        id: meta?.nextBeforeId,
        createdAt: meta?.nextBeforeCreatedAt,
      });
    } catch (err) {
      setHistoryMetaByConv((prev) => {
        const cur = prev.get(k);
        return cur ? new Map(prev).set(k, { ...cur, loadingOlder: false }) : prev;
      });
      showToast(err instanceof Error ? err.message : String(err));
    }
  }, [activeConv, historyMetaByConv, reloadMessagesFromServer, setHistoryMetaByConv, showToast]);

  const handleAttachFile = useCallback(
    async (file: File) => {
      if (!activeConv || !activeAccount) return;
      setUploadingAttachment(true);
      try {
        const res = await attachmentCacheRef.current.uploadEncryptedAttachment(
          activeAccount,
          activeConv.channelId,
          file,
        );
        if (res.suggestP2p) {
          const dm = activeAccount.dms.find((d) => d.channel_id === activeConv.channelId);
          if (
            activeConv.kind === "dm" &&
            dm &&
            !dm.is_group &&
            activeConv.peerUserId &&
            p2pRef.current &&
            managerRef.current
          ) {
            const { epoch } = await managerRef.current.ensureChannelCek(
              activeConv.accountKey,
              activeConv.channelId,
              { isDm: true },
            );
            await p2pRef.current.sendFileDirect(activeAccount, dm.dm_id, activeConv.peerUserId, epoch, file);
            showToast(`Started direct P2P transfer for ${file.name}.`);
          } else {
            const capMiB = Math.round((activeAccount.payload.max_upload_bytes ?? 25 * 1024 * 1024) / (1024 * 1024));
            showToast(
              `File exceeds server upload limit (${capMiB} MiB). Direct P2P transfer is only available in 1:1 DMs.`,
            );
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
    },
    [activeAccount, activeConv, attachmentCacheRef, handleSendTo, managerRef, p2pRef, setUploadingAttachment, showToast],
  );

  const handleVotePoll = useCallback(
    async (poll: PollView, optionId: string) => {
      if (!activeConv || !activeAccount) return;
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
              const updatedMsg = {
                ...m,
                body_json: JSON.stringify({
                  ...body,
                  poll: { ...body.poll, options, totalVotes: options.reduce((s, o) => s + o.votes, 0) },
                }),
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
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [activeAccount, activeConv, queuePopoutSync, setMessagesByConv, showToast],
  );

  const handleClosePoll = useCallback(
    async (poll: PollView) => {
      if (!activeConv || !activeAccount) return;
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
    },
    [activeAccount, activeConv, queuePopoutSync, setMessagesByConv, showToast],
  );

  const handleReact = useCallback(
    async (messageId: string, emoji: string, removeSlotId?: string) => {
      if (!activeConv || !activeAccount) return;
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
    },
    [activeAccount, activeConv, queuePopoutSync, setMessagesByConv, showToast],
  );

  return {
    handleEdit,
    handleDelete,
    handleLoadOlder,
    handleAttachFile,
    handleVotePoll,
    handleClosePoll,
    handleReact,
  };
}
