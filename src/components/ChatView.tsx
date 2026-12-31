import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { PresenceStatus } from "@campfire/sdk/browser";
import {
  executeClientSlashCommand,
  mergeSlashCommands,
} from "../utils/slashCommands";
import {
  computeVirtualWindow,
  parseChatMessage,
  sanitizeUntrustedText,
  wrapSelection,
  type FormatNode,
} from "../utils/chatFormat";
import { formatByteSize } from "../utils/filename";
import {
  BRIDGE_ACTIVE_LABEL,
  filterSlashCommands,
  getHeaderTrustBadge,
  getMessageTrustBadges,
} from "../utils/trustBadges";
import { userInitials } from "../services/avatarCache";
import type {
  AttachmentMeta,
  CachedMessage,
  ConversationRef,
  HistoryPageMeta,
  MessageBodyData,
  PollView,
  RetentionMode,
  SlashCommandItem,
} from "../types";
import { EmojiPicker } from "./EmojiPicker";
import { ConfirmModal } from "./ConfirmModal";
import {
  IconClose,
  IconDownload,
  IconFlame,
  IconHash,
  IconImport,
  IconPanel,
  IconPaperclip,
  IconPhone,
  IconPoll,
  IconPopout,
  IconSend,
  IconShield,
  IconSmile,
  IconTrash,
  IconUsers,
  IconVideo,
} from "./Icons";

export const MAX_VISIBLE_DOM_ROWS = 60;

export interface P2pOfferState {
  transferId: string;
  filename: string;
  sizeBytes: number;
  status: "incoming" | "offering" | "transferring" | "done" | "error";
  progressPct: number;
  error?: string;
}

interface ChatViewProps {
  conversation: ConversationRef;
  currentUserId: string;
  messages: CachedMessage[];
  historyMeta?: HistoryPageMeta;
  customEmojis: Map<string, string>;
  previewUrls: Map<string, string>;
  avatarUrls: Map<string, string>;
  p2pStates: Map<string, P2pOfferState>;
  slashCommands: SlashCommandItem[];
  retentionMode: RetentionMode;
  supportsDeleteOnDelivery?: boolean;
  contactVerified?: boolean;
  inspectorOpen: boolean;
  sidebarOpen?: boolean;
  uploadingAttachment?: boolean;
  anyModalOpen?: boolean;
  canEditMessages?: boolean;
  focusMessageId?: string | null;
  onFocusMessageHandled?: () => void;
  onToggleSidebar?: () => void;
  onToggleInspector: () => void;
  onChangeRetention: (mode: RetentionMode) => void;
  onSend: (text: string, replyToId?: string | null) => Promise<void>;
  onEdit: (messageId: string, newText: string) => Promise<void>;
  onDelete: (messageId: string) => Promise<void>;
  onLoadOlder: () => Promise<void>;
  onAttachFile: (file: File) => Promise<void>;
  onAttachDroppedToken?: (dto: { token: string; filename: string; size_bytes: number; mime_guess?: string; header_b64?: string }) => Promise<void>;
  mentionMembers?: Array<{ username: string; displayName: string; isBot?: boolean }>;
  hasBots?: boolean;
  botNames?: string[];
  missingHistoricalKeysNotice?: boolean;
  currentUsername?: string;
  onDownloadAttachment: (meta: AttachmentMeta) => Promise<void>;
  onRequestPreview: (meta: AttachmentMeta) => void;
  onOpenLightbox: (src: string, meta: AttachmentMeta) => void;
  onVotePoll: (poll: PollView, optionId: string) => Promise<void>;
  onClosePoll: (poll: PollView) => Promise<void>;
  onReact: (messageId: string, emoji: string, removeSlotId?: string) => Promise<void>;
  onAcceptP2p?: (transferId: string) => void;
  onCancelP2p?: (transferId: string) => void;
  onOpenPollModal: () => void;
  onCreateQuickPoll?: (question: string, options: string[]) => Promise<void>;
  onOpenArchiveModal: () => void;
  onOpenFingerprint: () => void;
  onChangeStatus?: (status: PresenceStatus) => void;
  onChangeTheme?: (preset: string) => void;
  onOpenSettings?: () => void;
  onShowToast?: (msg: string) => void;
  onManageGroupDm?: () => void;
  onStartAudioCall?: () => void;
  onStartVideoCall?: () => void;
  onPopout: () => void;
}

const P2P_STATUS_LABELS: Record<P2pOfferState["status"], string> = {
  incoming: "Incoming file",
  offering: "Waiting for peer",
  transferring: "Transferring",
  done: "Complete",
  error: "Transfer failed",
};

export function parseMessageBody(rawJson: string): MessageBodyData {
  try {
    const obj = JSON.parse(rawJson) as Partial<MessageBodyData>;
    return {
      body: typeof obj.body === "string" ? obj.body : "",
      attachments: Array.isArray(obj.attachments) ? obj.attachments : undefined,
      archived_origin: obj.archived_origin,
      bridge_origin: Boolean(obj.bridge_origin),
      delete_on_delivery: Boolean(obj.delete_on_delivery),
      disappearing_seconds: obj.disappearing_seconds,
      poll: obj.poll,
      reactions: Array.isArray(obj.reactions) ? obj.reactions : undefined,
      p2p_offer: obj.p2p_offer,
    };
  } catch {
    return { body: rawJson };
  }
}

export function renderFormatNodes(
  nodes: FormatNode[],
  customEmojis: Map<string, string>,
  keyPrefix = "n",
  currentUsername?: string,
): ComponentChildren[] {
  return nodes.map((node, idx) => {
    const k = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "text":
        return <span key={k}>{node.text}</span>;
      case "bold":
        return <strong key={k}>{renderFormatNodes(node.children, customEmojis, k, currentUsername)}</strong>;
      case "italic":
        return <em key={k}>{renderFormatNodes(node.children, customEmojis, k, currentUsername)}</em>;
      case "underline":
        return <u key={k}>{renderFormatNodes(node.children, customEmojis, k, currentUsername)}</u>;
      case "mention": {
        const isSelf =
          Boolean(currentUsername) &&
          node.username.toLowerCase() === currentUsername!.trim().toLowerCase();
        return (
          <span
            key={k}
            className={`msg-mention${isSelf ? " self" : ""}`}
            style={{
              background: "var(--cf-mention-bg)",
              color: isSelf ? "var(--cf-accent)" : "var(--cf-text-primary)",
              borderRadius: "4px",
              padding: "0 4px",
              fontWeight: isSelf ? 600 : 500,
            }}
          >
            @{node.username}
          </span>
        );
      }
      case "code":
        return (
          <code key={k} className="msg-inline-code">
            {node.text}
          </code>
        );
      case "code_block":
        return (
          <pre key={k} className="msg-code-block">
            <code>{node.text}</code>
          </pre>
        );
      case "link":
        return (
          <a key={k} href={node.href} target="_blank" rel="noopener noreferrer">
            {node.label}
          </a>
        );
      case "emoji": {
        const url = customEmojis.get(node.shortcode.toLowerCase());
        if (url) {
          return <img key={k} className="msg-custom-emoji" src={url} alt={`:${node.shortcode}:`} title={`:${node.shortcode}:`} />;
        }
        return <span key={k}>:{node.shortcode}:</span>;
      }
      default:
        return null;
    }
  });
}

export function formatMessageTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function ChatView({
  conversation,
  currentUserId,
  messages,
  historyMeta,
  customEmojis,
  previewUrls,
  avatarUrls,
  p2pStates,
  slashCommands,
  retentionMode,
  supportsDeleteOnDelivery = false,
  contactVerified,
  inspectorOpen,
  sidebarOpen = false,
  uploadingAttachment = false,
  anyModalOpen = false,
  canEditMessages = true,
  focusMessageId = null,
  onFocusMessageHandled,
  onToggleSidebar,
  onToggleInspector,
  onChangeRetention,
  onSend,
  onEdit,
  onDelete,
  onLoadOlder,
  onAttachFile,
  onAttachDroppedToken,
  mentionMembers = [],
  hasBots = false,
  botNames = [],
  missingHistoricalKeysNotice = false,
  currentUsername,
  onDownloadAttachment,
  onRequestPreview,
  onOpenLightbox,
  onVotePoll,
  onClosePoll,
  onReact,
  onAcceptP2p,
  onCancelP2p,
  onOpenPollModal,
  onCreateQuickPoll,
  onOpenArchiveModal,
  onOpenFingerprint,
  onChangeStatus,
  onChangeTheme,
  onOpenSettings,
  onShowToast,
  onManageGroupDm,
  onStartAudioCall,
  onStartVideoCall,
  onPopout,
}: ChatViewProps) {
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<CachedMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<CachedMessage | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [reactTargetId, setReactTargetId] = useState<string | null>(null);
  const [windowStart, setWindowStart] = useState<number>(Math.max(0, messages.length - MAX_VISIBLE_DOM_ROWS));
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(520);
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const [unreadWhileUp, setUnreadWhileUp] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [caretPos, setCaretPos] = useState<number | null>(null);
  const [dismissedEpochNoticeKey, setDismissedEpochNoticeKey] = useState<string | null>(null);
  const [slashIdx, setSlashIdx] = useState(0);
  const [sending, setSending] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);
  const anyModalOpenRef = useRef(anyModalOpen);
  anyModalOpenRef.current = anyModalOpen;
  const lastTailIdRef = useRef<string | null>(messages[messages.length - 1]?.message_id ?? null);

  const jumpToMessage = (targetId: string) => {
    const idx = messages.findIndex((m) => m.message_id === targetId);
    if (idx < 0) return false;
    const targetStart = Math.max(0, Math.min(idx - 10, Math.max(0, messages.length - MAX_VISIBLE_DOM_ROWS)));
    const targetScroll = Math.max(0, idx * 64 - Math.floor(viewportHeight / 2));
    setWindowStart(targetStart);
    setScrollTop(targetScroll);
    if (feedRef.current) feedRef.current.scrollTop = targetScroll;
    setHighlightedId(targetId);
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedId((cur) => (cur === targetId ? null : cur));
    }, 2200);
    requestAnimationFrame(() => {
      const el = feedRef.current?.querySelector(`[data-message-id="${CSS.escape(targetId)}"]`) as HTMLElement | null;
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return true;
  };

  useEffect(() => {
    if (!focusMessageId) return;
    if (jumpToMessage(focusMessageId)) {
      onFocusMessageHandled?.();
    }
  }, [focusMessageId, messages.length]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Clear conversation-scoped composer & scroll state and re-anchor virtualized window on switch.
  useEffect(() => {
    setWindowStart(Math.max(0, messages.length - MAX_VISIBLE_DOM_ROWS));
    setIsScrolledUp(false);
    setUnreadWhileUp(0);
    setScrollTop(0);
    setConfirmDeleteId(null);
    setMentionDismissed(false);
    setMentionIdx(0);
    lastTailIdRef.current = messages[messages.length - 1]?.message_id ?? null;
    setEditingMsg(null);
    setReplyTo(null);
    setReactTargetId(null);
    setShowEmoji(false);
  }, [conversation.accountKey, conversation.channelId]);

  useEffect(() => {
    const tailId = messages[messages.length - 1]?.message_id ?? null;
    const prevTailId = lastTailIdRef.current;
    let appendedNew = 0;
    if (tailId && tailId !== prevTailId) {
      if (prevTailId) {
        const prevIdx = messages.findIndex((m) => m.message_id === prevTailId);
        appendedNew = prevIdx >= 0 ? messages.length - 1 - prevIdx : 1;
      } else {
        appendedNew = 0;
      }
    }
    lastTailIdRef.current = tailId;
    const el = feedRef.current;
    const nearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (nearBottom) {
      setIsScrolledUp(false);
      setUnreadWhileUp(0);
      setWindowStart(Math.max(0, messages.length - MAX_VISIBLE_DOM_ROWS));
      requestAnimationFrame(() => {
        if (feedRef.current) {
          feedRef.current.scrollTop = feedRef.current.scrollHeight;
          setScrollTop(feedRef.current.scrollTop);
          setViewportHeight(feedRef.current.clientHeight || 520);
        }
      });
    } else if (appendedNew > 0) {
      setUnreadWhileUp((n) => n + appendedNew);
    }
  }, [messages.length, messages[messages.length - 1]?.message_id]);

  // Listen for Tauri native DragDropEvent (`desktop-files-dropped` & `desktop-drag-state`) for zero-RAM path upload.
  useEffect(() => {
    if (!onAttachDroppedToken || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    let cancelled = false;
    let unlistenDrop: (() => void) | undefined;
    let unlistenDrag: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(async ({ listen }) => {
        const dropFn = await listen<
          Array<{ token: string; filename: string; size_bytes: number; mime_guess?: string; header_b64?: string }>
        >("desktop-files-dropped", (ev) => {
          setDragActive(false);
          if (anyModalOpenRef.current) return;
          if (!Array.isArray(ev.payload)) return;
          for (const item of ev.payload) {
            if (item?.token) void onAttachDroppedToken(item);
          }
        });
        const dragFn = await listen<boolean>("desktop-drag-state", (ev) => {
          if (anyModalOpenRef.current) {
            setDragActive(false);
            return;
          }
          setDragActive(Boolean(ev.payload));
        });
        if (cancelled) {
          dropFn();
          dragFn();
        } else {
          unlistenDrop = dropFn;
          unlistenDrag = dragFn;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlistenDrop?.();
      unlistenDrag?.();
    };
  }, [onAttachDroppedToken]);

  const virtualWin = useMemo(() => {
    if (messages.length > MAX_VISIBLE_DOM_ROWS && isScrolledUp) {
      return computeVirtualWindow({
        totalCount: messages.length,
        scrollTop,
        viewportHeight,
        estimatedRowHeight: 64,
        maxVisibleRows: MAX_VISIBLE_DOM_ROWS,
      });
    }
    const start = Math.max(0, Math.min(windowStart, Math.max(0, messages.length - MAX_VISIBLE_DOM_ROWS)));
    const end = Math.min(messages.length, start + MAX_VISIBLE_DOM_ROWS);
    return {
      start,
      end,
      topSpacerPx: start * 64,
      bottomSpacerPx: Math.max(0, (messages.length - end) * 64),
    };
  }, [messages.length, isScrolledUp, scrollTop, viewportHeight, windowStart]);

  const visibleMessages = useMemo(
    () => messages.slice(virtualWin.start, virtualWin.end),
    [messages, virtualWin.start, virtualWin.end],
  );

  // Request missing image previews outside render to avoid request storms.
  useEffect(() => {
    for (const msg of visibleMessages) {
      const parsed = parseMessageBody(msg.body_json);
      if (!parsed.attachments) continue;
      for (const att of parsed.attachments) {
        if (/^image\//i.test(att.mime_type) && att.preview_attachment_id && !previewUrls.has(att.attachment_id)) {
          onRequestPreview(att);
        }
      }
    }
  }, [visibleMessages, previewUrls, onRequestPreview]);

  const mergedSlashCommands = useMemo(
    () => mergeSlashCommands(conversation.kind, slashCommands),
    [conversation.kind, slashCommands],
  );

  const slashSuggestions = useMemo(
    () => filterSlashCommands(draft, mergedSlashCommands, 10),
    [draft, mergedSlashCommands],
  );

  const mentionMatch = useMemo(() => {
    if (mentionDismissed) return null;
    const pos = caretPos === null ? draft.length : Math.min(caretPos, draft.length);
    const before = draft.slice(0, pos);
    const m = /(?:^|[\s([{"'])@([a-zA-Z0-9._-]{0,32})$/.exec(before);
    return m ? m[1].toLowerCase() : null;
  }, [draft, caretPos, mentionDismissed]);

  useEffect(() => {
    setMentionIdx(0);
  }, [mentionMatch]);

  const mentionSuggestions = useMemo(() => {
    if (mentionMatch === null || mentionMembers.length === 0) return [];
    return mentionMembers
      .filter(
        (m) =>
          m.username.toLowerCase().includes(mentionMatch) ||
          m.displayName.toLowerCase().includes(mentionMatch),
      )
      .slice(0, 6);
  }, [mentionMatch, mentionMembers]);

  const insertMention = (username: string) => {
    const pos = textareaRef.current?.selectionStart ?? draft.length;
    const before = draft.slice(0, pos);
    const after = draft.slice(pos);
    const replaced = before.replace(/@([a-zA-Z0-9._-]{0,32})$/, `@${username} `);
    const nextPos = replaced.length;
    setDraft(replaced + after);
    setMentionDismissed(false);
    setCaretPos(nextPos);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextPos, nextPos);
    });
  };

  const byId = useMemo(() => new Map(messages.map((m) => [m.message_id, m])), [messages]);
  const hasVerifyFailure = useMemo(() => messages.some((m) => !m.verified), [messages]);
  const headerBadge = getHeaderTrustBadge({
    bridgeActive: conversation.bridgeActive,
    contactVerified,
  });

  const resizeComposer = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(180, Math.max(36, ta.scrollHeight))}px`;
  };

  const applyWrap = (marker: string) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const start = ta.selectionStart ?? draft.length;
    const end = ta.selectionEnd ?? draft.length;
    const next = wrapSelection(draft, start, end, marker);
    setDraft(next.value);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(next.nextStart, next.nextEnd);
      resizeComposer();
    });
  };

  const handleSubmit = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      if (editingMsg) {
        await onEdit(editingMsg.message_id, text);
        setEditingMsg(null);
      } else {
        const handledLocally = await executeClientSlashCommand(text, {
          conversationKind: conversation.kind,
          availableCommands: mergedSlashCommands,
          onSendText: (nextText) => onSend(nextText, replyTo?.message_id ?? null),
          onOpenPollModal,
          onCreateQuickPoll,
          onOpenFingerprint,
          onChangeStatus,
          onChangeTheme,
          onOpenSettings,
          onNotify: onShowToast,
        });
        if (!handledLocally) {
          await onSend(text, replyTo?.message_id ?? null);
        }
        setReplyTo(null);
      }
      setDraft("");
      requestAnimationFrame(() => resizeComposer());
    } finally {
      setSending(false);
    }
  };

  const onComposerKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const isMod = e.ctrlKey || e.metaKey;
    if (isMod && e.key.toLowerCase() === "b") {
      e.preventDefault();
      applyWrap("**");
      return;
    }
    if (isMod && e.key.toLowerCase() === "i") {
      e.preventDefault();
      applyWrap("*");
      return;
    }
    if (isMod && e.key.toLowerCase() === "u") {
      e.preventDefault();
      applyWrap("__");
      return;
    }
    if (mentionSuggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionSuggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIdx((i) => (i - 1 + mentionSuggestions.length) % mentionSuggestions.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        const picked = mentionSuggestions[mentionIdx % mentionSuggestions.length];
        if (picked) insertMention(picked.username);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMentionDismissed(true);
        return;
      }
    }
    if (e.key === "Escape" && (editingMsg || replyTo)) {
      e.preventDefault();
      if (editingMsg) {
        setEditingMsg(null);
        setDraft("");
      }
      if (replyTo) setReplyTo(null);
      return;
    }
    if (slashSuggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIdx((i) => (i + 1) % slashSuggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIdx((i) => (i - 1 + slashSuggestions.length) % slashSuggestions.length);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const cmd = slashSuggestions[slashIdx % slashSuggestions.length];
        if (cmd) setDraft(`/${cmd.name} `);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        const cmd = slashSuggestions[slashIdx % slashSuggestions.length];
        const trimmed = draft.trim();
        if (cmd && trimmed.startsWith("/") && !/\s/.test(trimmed)) {
          if (trimmed.slice(1).toLowerCase() !== cmd.name.toLowerCase()) {
            e.preventDefault();
            setDraft(`/${cmd.name} `);
            return;
          }
        }
      }
    }
    // ArrowUp quick-edit when composer is empty and not currently editing.
    if (canEditMessages !== false && e.key === "ArrowUp" && !draft.trim() && !editingMsg) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const candidate = messages[i];
        if (candidate.author_id === currentUserId && candidate.message_type === "default") {
          const parsed = parseMessageBody(candidate.body_json);
          if (parsed.body) {
            e.preventDefault();
            setEditingMsg(candidate);
            setReplyTo(null);
            setDraft(parsed.body);
            requestAnimationFrame(() => {
              const ta = textareaRef.current;
              if (ta) {
                ta.focus();
                ta.setSelectionRange(parsed.body.length, parsed.body.length);
              }
              resizeComposer();
            });
            return;
          }
        }
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <section
      className="chat-pane"
      aria-label={conversation.title}
      style={{ position: "relative" }}
      onDragEnter={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          dragDepthRef.current += 1;
          setDragActive(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
        }
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragActive(false);
        const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
        if (files.length > 0) {
          void (async () => {
            for (const f of files) {
              await onAttachFile(f);
            }
          })();
        }
      }}
    >
      {dragActive && (
        <div
          role="status"
          style={{
            position: "absolute",
            inset: "8px",
            zIndex: 20,
            borderRadius: "var(--radius-md)",
            border: "2px dashed var(--cf-accent)",
            background: "var(--cf-bg-elevated)",
            opacity: 0.92,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontWeight: 600,
            pointerEvents: "none",
          }}
        >
          Drop file(s) to encrypt and send
        </div>
      )}
      <header className="chat-header">
        <div className="chat-header-left">
          {onToggleSidebar && (
            <button
              type="button"
              className={`icon-btn sidebar-toggle-btn ${sidebarOpen ? "active" : ""}`}
              title="Toggle Channels"
              aria-label="Toggle channels sidebar"
              onClick={onToggleSidebar}
            >
              <IconPanel size={16} />
            </button>
          )}
          {conversation.channelKind === "video" || conversation.channelKind === "voice" ? (
            <IconVideo size={18} />
          ) : conversation.channelKind === "campfire" ? (
            <IconFlame size={18} />
          ) : (
            <IconHash size={18} />
          )}
          <span className="chat-header-title">{conversation.title}</span>
          <span className="muted" style={{ fontSize: "0.78em" }}>
            {conversation.serverName}
          </span>
          {headerBadge && (
            <span className={`trust-pill ${headerBadge.kind}`} title={headerBadge.title}>
              {headerBadge.label}
            </span>
          )}
          {(hasBots || botNames.length > 0) && (
            <span
              className="trust-pill warning"
              tabIndex={0}
              aria-label={
                botNames.length > 0
                  ? `Bots or AI agents present: ${botNames.join(", ")}`
                  : "One or more bots or AI agents have access to this channel"
              }
              title={
                botNames.length > 0
                  ? `Bots / AI agents present: ${botNames.join(", ")}`
                  : "One or more bots or AI agents have access to this channel"
              }
            >
              Bot / AI Present
            </span>
          )}
        </div>
        <div className="chat-header-actions">
          {(conversation.kind === "dm" || conversation.kind === "group_dm") && onStartAudioCall && (
            <button
              type="button"
              className="icon-btn"
              title="Start Audio Call (SFrame E2EE)"
              aria-label="Start Audio Call"
              onClick={onStartAudioCall}
            >
              <IconPhone size={16} />
            </button>
          )}
          {(conversation.kind === "dm" || conversation.kind === "group_dm" || conversation.channelKind === "video" || conversation.channelKind === "voice") && onStartVideoCall && (
            <button
              type="button"
              className="icon-btn"
              title={conversation.kind === "channel" ? "Join Video Channel" : "Start Video Call (SFrame E2EE)"}
              aria-label={conversation.kind === "channel" ? "Join Video Channel" : "Start Video Call"}
              onClick={onStartVideoCall}
            >
              <IconVideo size={16} />
            </button>
          )}
          {conversation.kind === "dm" && conversation.peerUserId && (
            <button type="button" className="icon-btn" title="Safety Fingerprint" aria-label="Safety Fingerprint" onClick={onOpenFingerprint}>
              <IconShield size={16} />
            </button>
          )}
          {conversation.kind === "group_dm" && onManageGroupDm && (
            <button type="button" className="icon-btn" title="Manage Group" aria-label="Manage Group" onClick={onManageGroupDm}>
              <IconUsers size={16} />
            </button>
          )}
          <button type="button" className="icon-btn" title="Create Poll" aria-label="Create Poll" onClick={onOpenPollModal}>
            <IconPoll size={16} />
          </button>
          <button type="button" className="icon-btn" title="Import Archive" aria-label="Import Archive" onClick={onOpenArchiveModal}>
            <IconImport size={16} />
          </button>
          <button type="button" className="icon-btn" title="Pop Out Chat" aria-label="Pop Out Chat" onClick={onPopout}>
            <IconPopout size={16} />
          </button>
          <button
            type="button"
            className={`icon-btn ${inspectorOpen ? "active" : ""}`}
            title="Toggle Inspector Drawer"
            aria-label="Toggle Inspector Drawer"
            onClick={onToggleInspector}
          >
            <IconPanel size={16} />
          </button>
        </div>
      </header>

      {conversation.bridgeActive && (
        <div className="trust-banner bridge">
          <span>{BRIDGE_ACTIVE_LABEL}</span>
        </div>
      )}
      {hasVerifyFailure && (
        <div className="trust-banner unverified" role="alert">
          <span>One or more messages in this view failed signature verification.</span>
        </div>
      )}
      {(missingHistoricalKeysNotice || (historyMeta?.missingEpochs?.length ?? 0) > 0) &&
        dismissedEpochNoticeKey !== `${conversation.accountKey}::${conversation.channelId}` && (
          <div className="trust-banner" role="status" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
            <span>
              Some older messages were encrypted before this device joined (missing epoch key
              {(historyMeta?.missingEpochs?.length ?? 0) > 1 ? "s" : ""}). Approve or sync keys from an existing device, or restore via your recovery backup.
            </span>
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => setDismissedEpochNoticeKey(`${conversation.accountKey}::${conversation.channelId}`)}
            >
              Got it
            </button>
          </div>
        )}

      <div
        ref={feedRef}
        className="message-feed"
        role="log"
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget as HTMLDivElement;
          setScrollTop(el.scrollTop);
          setViewportHeight(el.clientHeight || 520);
          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          setIsScrolledUp(!nearBottom);
          if (nearBottom) {
            setUnreadWhileUp(0);
          }
        }}
      >
        {virtualWin.topSpacerPx > 0 && (
          <div style={{ height: `${virtualWin.topSpacerPx}px`, flexShrink: 0 }} aria-hidden="true" />
        )}
        {(virtualWin.start > 0 || historyMeta?.hasMore) && (
          <div className="load-older-bar">
            {virtualWin.start > 0 ? (
              <button
                type="button"
                className="btn sm"
                onClick={() => setWindowStart((s) => Math.max(0, s - 30))}
              >
                Show earlier loaded ({virtualWin.start})
              </button>
            ) : (
              <button
                type="button"
                className="btn sm"
                disabled={historyMeta?.loadingOlder}
                onClick={onLoadOlder}
              >
                {historyMeta?.loadingOlder ? "Loading..." : "Load older history"}
              </button>
            )}
          </div>
        )}

        {messages.length === 0 && (
          <div className="empty-state">
            <div style={{ fontWeight: 600 }}>No messages yet</div>
            <div style={{ fontSize: "0.86em" }}>
              Messages sent here are end-to-end encrypted with post-quantum keys.
            </div>
          </div>
        )}

        {visibleMessages.map((msg) => {
          const parsed = parseMessageBody(msg.body_json);
          const isSystem = msg.message_type === "system";
          const isArchivedImport =
            Boolean(parsed.archived_origin) &&
            (msg.message_type === "archived_import" || conversation.isArchived === true);
          const badges = getMessageTrustBadges({
            verified: msg.verified,
            verifyFailed: !msg.verified,
            bridgeActive: parsed.bridge_origin,
            archived: isArchivedImport,
          });
          const authorLabel = isArchivedImport && parsed.archived_origin
            ? sanitizeUntrustedText(parsed.archived_origin.original_author)
            : msg.author_name;
          const timeLabel = isArchivedImport && parsed.archived_origin
            ? sanitizeUntrustedText(parsed.archived_origin.original_timestamp)
            : formatMessageTime(msg.created_at);
          const replyMsg = msg.reply_to_id ? byId.get(msg.reply_to_id) : undefined;
          const av = avatarUrls.get(`${conversation.accountKey}::${msg.author_id}`);
          const p2p = parsed.p2p_offer ? p2pStates.get(parsed.p2p_offer.transfer_id) : undefined;

          if (isSystem) {
            return (
              <div key={msg.message_id} className="msg-row system-msg">
                <span>{parsed.body}</span>
              </div>
            );
          }

          return (
            <article
              key={msg.message_id}
              data-message-id={msg.message_id}
              className={`msg-row${highlightedId === msg.message_id ? " highlighted" : ""}`}
            >
              <span className="avatar">
                {av ? <img src={av} alt={authorLabel} /> : userInitials(authorLabel)}
              </span>
              <div className="msg-content">
                <div className="msg-meta">
                  <span className="msg-author">{authorLabel}</span>
                  <span className="msg-time">{timeLabel}</span>
                  {msg.edited_at && <span className="muted" style={{ fontSize: "0.72em" }}>(edited)</span>}
                  {badges.map((b) => (
                    <span key={b.label} className={`trust-pill ${b.kind}`} title={b.title}>
                      {b.label}
                    </span>
                  ))}
                </div>

                {msg.reply_to_id && (
                  replyMsg ? (
                    <button
                      type="button"
                      className="msg-reply-quote"
                      style={{ textAlign: "left", cursor: "pointer", background: "transparent", border: "none", padding: 0 }}
                      onClick={() => jumpToMessage(replyMsg.message_id)}
                    >
                      Replying to <strong>{replyMsg.author_name}</strong>: {parseMessageBody(replyMsg.body_json).body.slice(0, 90)}
                    </button>
                  ) : (
                    <div className="msg-reply-quote muted">
                      Replying to an earlier message
                    </div>
                  )
                )}

                {parsed.body && (
                  <div className="msg-body">
                    {renderFormatNodes(parseChatMessage(parsed.body), customEmojis, msg.message_id, currentUsername)}
                  </div>
                )}

                {parsed.attachments && parsed.attachments.length > 0 && (
                  <div className="msg-attachments">
                    {parsed.attachments.map((att) => {
                      const prevUrl = previewUrls.get(att.attachment_id);
                      const isImg = /^image\//i.test(att.mime_type);
                      const safeName = sanitizeUntrustedText(att.filename).trim() || "attachment";
                      if (isImg && prevUrl) {
                        return (
                          <button
                            key={att.attachment_id}
                            type="button"
                            className="attachment-preview-btn"
                            title={`Open ${safeName}`}
                            aria-label={`Open image ${safeName}`}
                            onClick={() => onOpenLightbox(prevUrl, { ...att, filename: safeName })}
                          >
                            <img className="attachment-preview-img" src={prevUrl} alt={safeName} />
                          </button>
                        );
                      }
                      return (
                        <div key={att.attachment_id} className="attachment-card">
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: "0.86em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {safeName}
                            </div>
                            <div className="muted" style={{ fontSize: "0.74em" }}>
                              {formatByteSize(att.size_bytes)}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="icon-btn"
                            title={`Download ${safeName}`}
                            aria-label={`Download ${safeName}`}
                            onClick={() => void onDownloadAttachment({ ...att, filename: safeName })}
                          >
                            <IconDownload size={15} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {parsed.poll && (
                  <div className="poll-card">
                    <div className="poll-question">{parsed.poll.question}</div>
                    {parsed.poll.options.map((opt) => {
                      const pct = parsed.poll!.totalVotes > 0 ? Math.round((opt.votes / parsed.poll!.totalVotes) * 100) : 0;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className={`poll-option-btn ${opt.votedByMe ? "selected" : ""}`}
                          aria-pressed={opt.votedByMe}
                          disabled={parsed.poll!.closed}
                          onClick={() => void onVotePoll(parsed.poll!, opt.id)}
                        >
                          <span className="poll-bar" style={{ width: `${pct}%` }} />
                          <span className="poll-option-content">
                            <span>{opt.label}</span>
                            <span className="muted">{opt.votes} ({pct}%)</span>
                          </span>
                        </button>
                      );
                    })}
                    <div className="pill-row" style={{ justifyContent: "space-between", fontSize: "0.76em" }}>
                      <span className="muted">
                        {parsed.poll.totalVotes} {parsed.poll.totalVotes === 1 ? "vote" : "votes"} · {parsed.poll.closed ? "Closed" : "Open"}
                      </span>
                      {!parsed.poll.closed && msg.author_id === currentUserId && (
                        <button type="button" className="btn sm" onClick={() => void onClosePoll(parsed.poll!)}>
                          Close Poll
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {parsed.p2p_offer && (
                  <div className="p2p-card">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                      <strong style={{ fontSize: "0.88em" }}>
                        Direct P2P: {sanitizeUntrustedText(parsed.p2p_offer.filename)}
                      </strong>
                      <span className="muted" style={{ fontSize: "0.76em" }}>
                        {formatByteSize(parsed.p2p_offer.size_bytes)}
                      </span>
                    </div>
                    {p2p && (
                      <>
                        <div className="progress-track">
                          <div className="progress-fill" style={{ width: `${p2p.progressPct}%` }} />
                        </div>
                        <div className="muted" style={{ fontSize: "0.76em" }}>
                          {p2p.status === "error"
                            ? p2p.error || "Transfer failed"
                            : `${P2P_STATUS_LABELS[p2p.status]} (${p2p.progressPct}%)`}
                        </div>
                      </>
                    )}
                    <div className="row-start">
                      {onAcceptP2p && (!p2p || p2p.status === "incoming") && (
                        <button type="button" className="btn sm primary" onClick={() => onAcceptP2p(parsed.p2p_offer!.transfer_id)}>
                          Accept File
                        </button>
                      )}
                      {onCancelP2p && p2p && (p2p.status === "incoming" || p2p.status === "offering" || p2p.status === "transferring") && (
                        <button type="button" className="btn sm" onClick={() => onCancelP2p(parsed.p2p_offer!.transfer_id)}>
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {parsed.reactions && parsed.reactions.length > 0 && (
                  <div className="reactions-row">
                    {parsed.reactions.map((r) => (
                      <button
                        key={r.emoji}
                        type="button"
                        className={`reaction-pill ${r.mine ? "active mine" : ""}`}
                        onClick={() => {
                          const removeSlotId = r.mine ? r.slotIds[r.slotIds.length - 1] : undefined;
                          void onReact(msg.message_id, r.emoji, removeSlotId);
                        }}
                      >
                        <span>{r.emoji}</span>
                        <span>{r.count}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="msg-actions">
                <button
                  type="button"
                  className="msg-action-btn"
                  title="React"
                  aria-label="Add reaction"
                  onClick={() => setReactTargetId(msg.message_id)}
                >
                  +😊
                </button>
                <button
                  type="button"
                  className="msg-action-btn"
                  title="Reply"
                  onClick={() => {
                    setEditingMsg(null);
                    setReplyTo(msg);
                    textareaRef.current?.focus();
                  }}
                >
                  Reply
                </button>
                {msg.author_id === currentUserId && (
                  <>
                    {canEditMessages !== false && (
                      <button
                        type="button"
                        className="msg-action-btn"
                        title="Edit"
                        onClick={() => {
                          setReplyTo(null);
                          setEditingMsg(msg);
                          setDraft(parsed.body);
                          requestAnimationFrame(() => textareaRef.current?.focus());
                        }}
                      >
                        Edit
                      </button>
                    )}
                    <button
                      type="button"
                      className="msg-action-btn danger"
                      title="Delete (Shift+Click to skip confirmation)"
                      aria-label="Delete message"
                      onClick={(e) => {
                        if (e.shiftKey) {
                          void onDelete(msg.message_id);
                        } else {
                          setConfirmDeleteId(msg.message_id);
                        }
                      }}
                    >
                      <IconTrash size={13} />
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })}

        {virtualWin.bottomSpacerPx > 0 && (
          <div style={{ height: `${virtualWin.bottomSpacerPx}px`, flexShrink: 0 }} aria-hidden="true" />
        )}

        {(isScrolledUp || messages.length > virtualWin.end) && (
          <div className="load-older-bar" style={{ position: "sticky", bottom: "8px", zIndex: 5 }}>
            <button
              type="button"
              className="btn sm primary"
              onClick={() => {
                setIsScrolledUp(false);
                setUnreadWhileUp(0);
                setWindowStart(Math.max(0, messages.length - MAX_VISIBLE_DOM_ROWS));
                requestAnimationFrame(() => {
                  if (feedRef.current) {
                    feedRef.current.scrollTop = feedRef.current.scrollHeight;
                    setScrollTop(feedRef.current.scrollTop);
                  }
                });
              }}
            >
              {unreadWhileUp > 0 ? `Jump to latest (${unreadWhileUp} new)` : "Jump to latest"}
            </button>
          </div>
        )}
      </div>

      <div className="composer-wrap">
        {mentionSuggestions.length > 0 && (
          <div id="mention-listbox" className="slash-popup" role="listbox" aria-label="Mention suggestions">
            {mentionSuggestions.map((m, idx) => (
              <button
                key={m.username}
                id={`mention-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={idx === mentionIdx % mentionSuggestions.length}
                className={`slash-item ${idx === mentionIdx % mentionSuggestions.length ? "active" : ""}`}
                onClick={() => insertMention(m.username)}
              >
                <span>
                  <strong>@{m.username}</strong>
                  <span className="muted"> · {m.displayName}</span>
                </span>
                {m.isBot && <span className="trust-pill archived">Bot</span>}
              </button>
            ))}
          </div>
        )}
        {slashSuggestions.length > 0 && (
          <div id="slash-listbox" className="slash-popup" role="listbox" aria-label="Slash commands">
            {slashSuggestions.map((cmd, idx) => (
              <button
                key={cmd.name}
                id={`slash-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={idx === slashIdx % slashSuggestions.length}
                className={`slash-item ${idx === slashIdx % slashSuggestions.length ? "active" : ""}`}
                onClick={() => {
                  setDraft(`/${cmd.name} `);
                  textareaRef.current?.focus();
                }}
              >
                <span>
                  <strong>/{cmd.name}</strong>
                  {cmd.botName && <span className="muted"> · {cmd.botName}</span>}
                </span>
                <span className="muted" style={{ fontSize: "0.8em" }}>{cmd.description}</span>
              </button>
            ))}
          </div>
        )}

        {(showEmoji || reactTargetId) && (
          <EmojiPicker
            customEmojis={customEmojis}
            onSelect={(token) => {
              if (reactTargetId) {
                void onReact(reactTargetId, token);
                setReactTargetId(null);
              } else {
                setDraft((d) => `${d}${token}`);
                textareaRef.current?.focus();
              }
            }}
            onClose={() => {
              setShowEmoji(false);
              setReactTargetId(null);
            }}
          />
        )}

        {uploadingAttachment && (
          <div className="upload-status-bar" role="status">
            <span>Encrypting and uploading attachment…</span>
          </div>
        )}

        {(replyTo || editingMsg) && (
          <div className="composer-context-bar">
            <span>
              {editingMsg
                ? "Editing message"
                : `Replying to ${replyTo?.author_name ?? "message"}`}
            </span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                if (editingMsg) setDraft("");
                setReplyTo(null);
                setEditingMsg(null);
                requestAnimationFrame(() => resizeComposer());
              }}
              aria-label="Cancel"
            >
              <IconClose size={14} />
            </button>
          </div>
        )}

        <div className="composer-box">
          <div className="composer-toolbar">
            <div className="composer-tools-left">
              <button type="button" className="btn sm" title="Bold (Ctrl+B)" aria-label="Bold" onClick={() => applyWrap("**")}>
                <strong>B</strong>
              </button>
              <button type="button" className="btn sm" title="Italic (Ctrl+I)" aria-label="Italic" onClick={() => applyWrap("*")}>
                <em>I</em>
              </button>
              <button type="button" className="btn sm" title="Underline (Ctrl+U)" aria-label="Underline" onClick={() => applyWrap("__")}>
                <u>U</u>
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Attach file"
                aria-label="Attach file"
                disabled={uploadingAttachment}
                onClick={() => {
                  if (
                    onAttachDroppedToken &&
                    typeof window !== "undefined" &&
                    "__TAURI_INTERNALS__" in window
                  ) {
                    void import("../sdk/tauriAdapters")
                      .then(({ pickFileForUpload }) => pickFileForUpload(256 * 1024 * 1024))
                      .then((picked) => {
                        if (picked) void onAttachDroppedToken(picked);
                      })
                      .catch(() => {});
                    return;
                  }
                  fileInputRef.current?.click();
                }}
              >
                <IconPaperclip size={16} />
              </button>
              <button type="button" className="icon-btn" title="Emoji" aria-label="Insert emoji" onClick={() => setShowEmoji((v) => !v)}>
                <IconSmile size={16} />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                className="sr-only"
                aria-label="Select file to attach"
                onChange={(e) => {
                  const f = (e.target as HTMLInputElement).files?.[0];
                  if (f) void onAttachFile(f);
                  (e.target as HTMLInputElement).value = "";
                }}
              />
            </div>
            <div className="composer-tools-right">
              {conversation.kind === "dm" && (
                <select
                  className="retention-select"
                  value={retentionMode}
                  aria-label="Message retention mode"
                  title="Keep saves history; Disappearing removes messages after a timer; After delivery deletes the server copy once received"
                  onChange={(e) => onChangeRetention((e.target as HTMLSelectElement).value as RetentionMode)}
                >
                  <option value="archive">Keep</option>
                  <option value="disappearing">Disappearing</option>
                  {supportsDeleteOnDelivery && (
                    <option value="after_delivery">After delivery</option>
                  )}
                </select>
              )}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "flex-end", gap: "8px" }}>
            <textarea
              ref={textareaRef}
              className="composer-textarea"
              rows={1}
              value={draft}
              aria-label={`Message ${conversation.kind === "channel" ? `#${conversation.title}` : conversation.title}`}
              aria-expanded={mentionSuggestions.length > 0 || slashSuggestions.length > 0}
              aria-controls={
                mentionSuggestions.length > 0
                  ? "mention-listbox"
                  : slashSuggestions.length > 0
                    ? "slash-listbox"
                    : undefined
              }
              aria-activedescendant={
                mentionSuggestions.length > 0
                  ? `mention-opt-${mentionIdx % mentionSuggestions.length}`
                  : slashSuggestions.length > 0
                    ? `slash-opt-${slashIdx % slashSuggestions.length}`
                    : undefined
              }
              placeholder={`Message ${conversation.kind === "channel" ? `#${conversation.title}` : conversation.title}...`}
              onInput={(e) => {
                const ta = e.target as HTMLTextAreaElement;
                setDraft(ta.value);
                setCaretPos(ta.selectionStart);
                setMentionDismissed(false);
                resizeComposer();
              }}
              onClick={(e) => setCaretPos((e.target as HTMLTextAreaElement).selectionStart)}
              onKeyUp={(e) => setCaretPos((e.target as HTMLTextAreaElement).selectionStart)}
              onPaste={(e) => {
                const files = e.clipboardData?.files ? Array.from(e.clipboardData.files) : [];
                if (files.length > 0) {
                  e.preventDefault();
                  void (async () => {
                    for (const f of files) {
                      await onAttachFile(f);
                    }
                  })();
                }
              }}
              onKeyDown={onComposerKeyDown}
            />
            <button
              type="button"
              className="btn primary sm"
              disabled={!draft.trim() || sending}
              onClick={() => void handleSubmit()}
              title="Send (Enter)"
              aria-label="Send message"
            >
              <IconSend size={14} />
            </button>
          </div>
          <div className="composer-hint">Enter to send · Shift+Enter for new line</div>
        </div>
      </div>

      {confirmDeleteId && (
        <ConfirmModal
          title="Delete Message?"
          body="This permanently removes the message from the server and your local history. Tip: Shift+Click Delete to skip this prompt."
          confirmLabel="Delete"
          danger
          onConfirm={() => {
            const id = confirmDeleteId;
            setConfirmDeleteId(null);
            void onDelete(id);
          }}
          onCancel={() => setConfirmDeleteId(null)}
        />
      )}
    </section>
  );
}
