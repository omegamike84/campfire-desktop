import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  THEME_SYNC_CHANNEL,
  applyThemeToDocument,
  loadThemeState,
  validateCustomTheme,
  watchSystemTheme,
  type CustomThemeEntry,
} from "../themes";
import type { CachedMessage } from "../types";
import { parseChatMessage, sanitizeSingleLineText, sanitizeUntrustedText } from "../utils/chatFormat";
import { getMessageTrustBadges } from "../utils/trustBadges";
import { formatByteSize } from "../utils/filename";
import type { PopoutSyncPayload } from "../utils/pagerMode";
import { formatMessageTime, parseMessageBody, renderFormatNodes } from "./ChatView";
import { EmojiPicker } from "./EmojiPicker";
import {
  IconClose,
  IconDownload,
  IconEdit,
  IconFullLayout,
  IconLock,
  IconPaperclip,
  IconPhone,
  IconReply,
  IconSend,
  IconShield,
  IconSmile,
  IconTrash,
  IconVideo,
} from "./Icons";

export const STREAM_POPOUT_CHANNEL = "campfire-desktop-stream-popout-v1";

interface StreamPopoutPayload {
  accountKey: string;
  channelId: string;
  streamerIdentity?: string | null;
  title?: string;
  streamerName?: string | null;
  e2eeActive?: boolean;
  frameDataUrl?: string | null;
  active: boolean;
}

interface StreamBroadcastFrame {
  type: "frame";
  accountKey: string;
  channelId: string;
  streamerIdentity?: string | null;
  streamerName?: string | null;
  e2eeActive?: boolean;
  active: boolean;
  blob: Blob;
}

const SAFE_FRAME_RE = /^data:image\/(png|jpeg|webp);base64,/i;
const ALLOWED_FRAME_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_STREAM_FRAME_BYTES = 512 * 1024;
const MAX_STREAM_DIM = 1920;

export function PopoutApp() {
  const params = new URLSearchParams(window.location.search);
  const accountKey = params.get("accountKey") ?? "";
  const channelId = params.get("channelId") ?? "";
  const streamerIdentity = params.get("streamerIdentity") ?? "";
  const kind = params.get("kind") ?? "channel";
  const isStream = kind === "stream";
  const isDm = kind === "dm";
  const isGroupDm = kind === "group_dm";
  const title = sanitizeSingleLineText(params.get("title") ?? (isStream ? "Stream" : "Chat")) || (isStream ? "Stream" : "Chat");

  const [messages, setMessages] = useState<CachedMessage[]>([]);
  const [currentUserId, setCurrentUserId] = useState("");
  const [currentUsername, setCurrentUsername] = useState("");
  const [canEditMessages, setCanEditMessages] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [customEmojiPairs, setCustomEmojiPairs] = useState<Array<[string, string]>>([]);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [streamInfo, setStreamInfo] = useState<StreamPopoutPayload | null>(null);
  const [hasBroadcastFrame, setHasBroadcastFrame] = useState(false);
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<CachedMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<CachedMessage | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const streamCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastBitmapRef = useRef<ImageBitmap | null>(null);
  const requestedPreviewsRef = useRef<Set<string>>(new Set());

  const customEmojisMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const [sc, url] of customEmojiPairs) {
      if (SAFE_FRAME_RE.test(url)) map.set(sc, url);
    }
    return map;
  }, [customEmojiPairs]);

  const byId = useMemo(() => {
    const map = new Map<string, CachedMessage>();
    for (const m of messages) map.set(m.message_id, m);
    return map;
  }, [messages]);

  useEffect(() => {
    let activePreset = loadThemeState().preset;
    let activeScale = loadThemeState().uiScale;
    let activeCustom: Record<string, CustomThemeEntry> = loadThemeState().customThemes;
    applyThemeToDocument(activePreset, { customThemes: activeCustom, uiScale: activeScale });
    const stopSys = watchSystemTheme((prefersLight) => {
      if (activePreset === "system") {
        applyThemeToDocument("system", { customThemes: activeCustom, uiScale: activeScale, prefersLight });
      }
    });
    let themeBc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      themeBc = new BroadcastChannel(THEME_SYNC_CHANNEL);
      themeBc.onmessage = (ev: MessageEvent<{
        type?: string;
        preset?: string;
        uiScale?: number;
        customThemes?: Record<string, CustomThemeEntry>;
      }>) => {
        const msg = ev.data;
        if (!msg || msg.type !== "theme_update" || typeof msg.preset !== "string") return;
        activePreset = msg.preset;
        activeScale = typeof msg.uiScale === "number" ? msg.uiScale : activeScale;
        if (msg.customThemes && typeof msg.customThemes === "object") {
          const validated: Record<string, CustomThemeEntry> = {};
          for (const [id, entry] of Object.entries(msg.customThemes)) {
            const check = validateCustomTheme(entry);
            if (check.ok) {
              validated[id] = { id, slug: check.slug, name: check.name, tokens: check.tokens };
            }
          }
          activeCustom = validated;
        }
        applyThemeToDocument(activePreset, { customThemes: activeCustom, uiScale: activeScale });
      };
      themeBc.postMessage({ type: "theme_request" });
    }
    return () => {
      stopSys();
      themeBc?.close();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let unlistenStream: (() => void) | undefined;

    if (isStream) {
      let bc: BroadcastChannel | null = null;
      let frameSeq = 0;
      let lastDrawnSeq = 0;
      const postVisibility = (focused: boolean) => {
        try {
          bc?.postMessage({
            type: "popout-visibility",
            accountKey,
            channelId,
            streamerIdentity,
            focused,
          });
        } catch {
          // ignore
        }
      };
      const onFocus = () => postVisibility(document.visibilityState === "visible");
      const onBlur = () => postVisibility(false);
      const onVisibilityChange = () =>
        postVisibility(document.visibilityState === "visible" && document.hasFocus());
      if (typeof BroadcastChannel !== "undefined") {
        bc = new BroadcastChannel(STREAM_POPOUT_CHANNEL);
        postVisibility(document.visibilityState === "visible" && document.hasFocus());
        window.addEventListener("focus", onFocus);
        window.addEventListener("blur", onBlur);
        document.addEventListener("visibilitychange", onVisibilityChange);
        bc.onmessage = (ev: MessageEvent<StreamBroadcastFrame>) => {
          const msg = ev.data;
          if (!msg || msg.type !== "frame") return;
          if (
            msg.accountKey !== accountKey ||
            msg.channelId !== channelId ||
            (streamerIdentity && msg.streamerIdentity && msg.streamerIdentity !== streamerIdentity)
          ) {
            return;
          }
          if (!msg.active || !(msg.blob instanceof Blob)) {
            setHasBroadcastFrame(false);
            setStreamInfo((prev) => (prev ? { ...prev, active: msg.active } : null));
            return;
          }
          if (
            msg.blob.size === 0 ||
            msg.blob.size > MAX_STREAM_FRAME_BYTES ||
            !ALLOWED_FRAME_MIMES.has(msg.blob.type.toLowerCase())
          ) {
            return;
          }
          const mySeq = ++frameSeq;
          setHasBroadcastFrame(true);
          setStreamInfo((prev) => ({
            accountKey: msg.accountKey,
            channelId: msg.channelId,
            streamerIdentity: msg.streamerIdentity,
            title: prev?.title || title,
            streamerName: sanitizeSingleLineText(msg.streamerName || prev?.streamerName || ""),
            e2eeActive: msg.e2eeActive ?? prev?.e2eeActive ?? true,
            active: true,
            frameDataUrl: null,
          }));
          if (typeof createImageBitmap === "function") {
            void createImageBitmap(msg.blob)
              .then((bmp) => {
                try {
                  if (cancelled || mySeq < lastDrawnSeq) return;
                  if (bmp.width > MAX_STREAM_DIM || bmp.height > MAX_STREAM_DIM) return;
                  const canvas = streamCanvasRef.current;
                  if (!canvas) return;
                  if (canvas.width !== bmp.width) canvas.width = bmp.width;
                  if (canvas.height !== bmp.height) canvas.height = bmp.height;
                  const ctx = canvas.getContext("2d");
                  if (ctx) {
                    ctx.drawImage(bmp, 0, 0);
                    lastDrawnSeq = mySeq;
                  }
                } finally {
                  bmp.close();
                }
              })
              .catch(() => {});
          }
        };
      }

      void listen<StreamPopoutPayload>("popout-stream-sync", (ev) => {
        if (
          ev.payload.accountKey === accountKey &&
          ev.payload.channelId === channelId &&
          (!streamerIdentity || !ev.payload.streamerIdentity || ev.payload.streamerIdentity === streamerIdentity)
        ) {
          if (!ev.payload.active) setHasBroadcastFrame(false);
          setStreamInfo((prev) => ({
            ...ev.payload,
            title: sanitizeSingleLineText(ev.payload.title || prev?.title || title) || title,
            streamerName: sanitizeSingleLineText(ev.payload.streamerName || prev?.streamerName || ""),
            e2eeActive: ev.payload.e2eeActive ?? prev?.e2eeActive ?? true,
            frameDataUrl:
              ev.payload.active && ev.payload.frameDataUrl && SAFE_FRAME_RE.test(ev.payload.frameDataUrl)
                ? ev.payload.frameDataUrl
                : ev.payload.active
                  ? (prev?.frameDataUrl ?? null)
                  : null,
          }));
        }
      }).then((fn) => {
        if (cancelled) {
          fn();
          return;
        }
        unlistenStream = fn;
        void invoke("popout_request_sync").catch((err) => setError(String(err)));
      });
      return () => {
        cancelled = true;
        window.removeEventListener("focus", onFocus);
        window.removeEventListener("blur", onBlur);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        postVisibility(false);
        try {
          bc?.postMessage({
            type: "stream_popout_closed",
            accountKey,
            channelId,
            streamerIdentity,
          });
        } catch {
          // ignore
        }
        unlistenStream?.();
        bc?.close();
        lastBitmapRef.current?.close();
        lastBitmapRef.current = null;
      };
    }

    void listen<PopoutSyncPayload>("popout-sync", (ev) => {
      const p = ev.payload;
      if (p.accountKey !== accountKey || p.channelId !== channelId) return;
      setMessages(Array.isArray(p.messages) ? p.messages : []);
      if (typeof p.currentUserId === "string") setCurrentUserId(p.currentUserId);
      if (typeof p.currentUsername === "string") setCurrentUsername(p.currentUsername);
      if (typeof p.canEditMessages === "boolean") setCanEditMessages(p.canEditMessages);
      if (typeof p.hasMore === "boolean") setHasMore(p.hasMore);
      if (typeof p.loadingOlder === "boolean") setLoadingOlder(p.loadingOlder);
      if (Array.isArray(p.customEmojis)) setCustomEmojiPairs(p.customEmojis);
      if (p.previewUrls && typeof p.previewUrls === "object") {
        setPreviewUrls((prev) => ({ ...prev, ...p.previewUrls }));
      }
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
      void invoke("popout_request_sync").catch((err) => setError(String(err)));
    });

    return () => {
      cancelled = true;
      unlisten?.();
      unlistenStream?.();
    };
  }, [accountKey, channelId, isStream, streamerIdentity, title]);

  // Auto-request encrypted image previews for attachments not yet hydrated.
  useEffect(() => {
    if (isStream) return;
    for (const m of messages.slice(-60)) {
      const parsed = parseMessageBody(m.body_json);
      for (const att of parsed.attachments ?? []) {
        if (!/^image\//i.test(att.mime_type)) continue;
        if (!att.preview_attachment_id || previewUrls[att.attachment_id]) continue;
        if (requestedPreviewsRef.current.has(att.attachment_id)) continue;
        requestedPreviewsRef.current.add(att.attachment_id);
        void invoke("popout_request_attachment_preview", {
          attachmentId: att.attachment_id,
        }).catch(() => {});
      }
    }
  }, [messages, previewUrls, isStream]);

  useEffect(() => {
    if (isStream) return;
    requestAnimationFrame(() => {
      if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
    });
  }, [messages.length, isStream]);

  if (isStream) {
    return (
      <div className="popout-shell">
        <header className="chat-header">
          <div className="chat-header-left">
            <IconVideo size={16} />
            <span className="chat-header-title">{streamInfo?.title || title}</span>
            {streamInfo?.e2eeActive && (
              <span className="trust-pill verified" title="End-to-end encrypted stream">
                <IconLock size={11} /> E2EE
              </span>
            )}
          </div>
          {streamInfo?.streamerName && (
            <span className="nav-tag">{streamInfo.streamerName}</span>
          )}
        </header>
        <div className="stream-popout-body">
          {streamInfo?.active !== false && hasBroadcastFrame ? (
            <canvas
              ref={streamCanvasRef}
              className="stream-popout-img"
              aria-label={`${streamInfo?.streamerName || "Remote"} screen share`}
            />
          ) : streamInfo?.active !== false && streamInfo?.frameDataUrl ? (
            <img
              className="stream-popout-img"
              src={streamInfo.frameDataUrl}
              alt={`${streamInfo.streamerName || "Remote"} screen share`}
            />
          ) : (
            <div className="empty-state">
              <IconVideo size={32} />
              <div style={{ fontWeight: 600 }}>
                {streamInfo?.active === false ? "Stream ended" : streamInfo?.streamerName ? `${streamInfo.streamerName} — Live Stream` : "Stream Pop-Out"}
              </div>
              <div className="muted" style={{ maxWidth: "380px", fontSize: "0.86em" }}>
                Keep the main Campfire Desktop window open to view the encrypted stream.
                {error ? ` (${error})` : ""}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const resizeComposer = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(140, Math.max(36, ta.scrollHeight))}px`;
  };

  const triggerAction = (action: "start_audio_call" | "start_video_call" | "verify_fingerprint" | "expand_desktop") => {
    setError(null);
    void invoke("popout_trigger_action", { action }).catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
    });
  };

  const pickFile = (mode: "encrypted" | "p2p") => {
    setError(null);
    void invoke("popout_pick_and_send_file", { mode }).catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
    });
  };

  const submit = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      if (editingMsg) {
        await invoke("popout_edit_message", { messageId: editingMsg.message_id, text });
        setEditingMsg(null);
      } else {
        await invoke("popout_send_message", {
          text,
          replyToId: replyTo?.message_id ?? null,
        });
        setReplyTo(null);
      }
      setDraft("");
      requestAnimationFrame(() => resizeComposer());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const deleteMessage = (messageId: string) => {
    setError(null);
    setConfirmDeleteId(null);
    void invoke("popout_delete_message", { messageId }).catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
    });
  };

  return (
    <div className="popout-shell">
      <header className="chat-header popout-header">
        <div className="chat-header-left">
          <IconLock size={14} className="muted" />
          <span className="chat-header-title">{title}</span>
        </div>
        <div className="chat-header-actions popout-header-actions">
          {(isDm || isGroupDm) && (
            <button
              type="button"
              className="icon-btn"
              title="Start Audio Call"
              aria-label="Start Audio Call"
              onClick={() => triggerAction("start_audio_call")}
            >
              <IconPhone size={15} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            title={isDm || isGroupDm ? "Start Video Call" : "Join Video Channel"}
            aria-label="Start Video Call"
            onClick={() => triggerAction("start_video_call")}
          >
            <IconVideo size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Send Encrypted File"
            aria-label="Send Encrypted File"
            onClick={() => pickFile("encrypted")}
          >
            <IconPaperclip size={15} />
          </button>
          {isDm && (
            <button
              type="button"
              className="btn sm popout-p2p-btn"
              title="Send Direct P2P File"
              aria-label="Send Direct P2P File"
              onClick={() => pickFile("p2p")}
            >
              P2P
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            title="Verify Safety Fingerprint"
            aria-label="Verify Safety Fingerprint"
            onClick={() => triggerAction("verify_fingerprint")}
          >
            <IconShield size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Expand in Desktop Mode"
            aria-label="Expand in Desktop Mode"
            onClick={() => triggerAction("expand_desktop")}
          >
            <IconFullLayout size={15} />
          </button>
        </div>
      </header>

      <div ref={feedRef} className="message-feed" role="log" aria-live="polite">
        {hasMore && (
          <div className="load-older-bar">
            <button
              type="button"
              className="btn sm"
              disabled={loadingOlder}
              onClick={() => {
                setError(null);
                void invoke("popout_load_older").catch((err) => {
                  setError(err instanceof Error ? err.message : String(err));
                });
              }}
            >
              {loadingOlder ? "Loading…" : "Load older messages"}
            </button>
          </div>
        )}
        {messages.slice(-80).map((m) => {
          const parsed = parseMessageBody(m.body_json);
          const isArchivedImport =
            Boolean(parsed.archived_origin) && m.message_type === "archived_import";
          const badges = getMessageTrustBadges({
            verified: m.verified,
            verifyFailed: !m.verified,
            bridgeActive: parsed.bridge_origin,
            archived: isArchivedImport,
          });
          const authorLabel =
            isArchivedImport && parsed.archived_origin
              ? sanitizeUntrustedText(parsed.archived_origin.original_author)
              : m.author_name;
          const timeLabel =
            isArchivedImport && parsed.archived_origin
              ? sanitizeUntrustedText(parsed.archived_origin.original_timestamp)
              : formatMessageTime(m.created_at);
          const replyMsg = m.reply_to_id ? byId.get(m.reply_to_id) : undefined;
          const isOwn = Boolean(currentUserId && m.author_id === currentUserId);
          return (
            <div key={m.message_id} className="msg-row">
              <div className="msg-content">
                <div className="msg-meta">
                  <span className="msg-author">{authorLabel}</span>
                  <span className="msg-time">{timeLabel}</span>
                  {m.edited_at && (
                    <span className="muted" style={{ fontSize: "0.72em" }}>
                      (edited)
                    </span>
                  )}
                  {badges.map((b) => (
                    <span key={b.label} className={`trust-pill ${b.kind}`} title={b.title}>
                      {b.label}
                    </span>
                  ))}
                  <span className="popout-msg-actions">
                    <button
                      type="button"
                      className="msg-action-btn"
                      title="Reply"
                      aria-label="Reply"
                      onClick={() => {
                        setEditingMsg(null);
                        setReplyTo(m);
                        textareaRef.current?.focus();
                      }}
                    >
                      <IconReply size={12} />
                    </button>
                    {isOwn && canEditMessages && m.message_type === "default" && (
                      <button
                        type="button"
                        className="msg-action-btn"
                        title="Edit"
                        aria-label="Edit message"
                        onClick={() => {
                          setReplyTo(null);
                          setEditingMsg(m);
                          setDraft(parsed.body || m.search_text);
                          requestAnimationFrame(() => {
                            resizeComposer();
                            textareaRef.current?.focus();
                          });
                        }}
                      >
                        <IconEdit size={12} />
                      </button>
                    )}
                    {isOwn && (
                      confirmDeleteId === m.message_id ? (
                        <span className="popout-confirm-del">
                          <button
                            type="button"
                            className="msg-action-btn danger"
                            onClick={() => deleteMessage(m.message_id)}
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            className="msg-action-btn"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="msg-action-btn danger"
                          title="Delete (Shift+Click to skip confirmation)"
                          aria-label="Delete message"
                          onClick={(e) => {
                            if (e.shiftKey) deleteMessage(m.message_id);
                            else setConfirmDeleteId(m.message_id);
                          }}
                        >
                          <IconTrash size={12} />
                        </button>
                      )
                    )}
                  </span>
                </div>
                {m.reply_to_id && (
                  <div className="msg-reply-quote muted">
                    {replyMsg
                      ? `Replying to ${replyMsg.author_name}: ${parseMessageBody(replyMsg.body_json).body.slice(0, 72)}`
                      : "Replying to an earlier message"}
                  </div>
                )}
                <div className="msg-body">
                  {renderFormatNodes(
                    parseChatMessage(parsed.body || m.search_text),
                    customEmojisMap,
                    m.message_id,
                    currentUsername,
                  )}
                </div>
                {parsed.attachments && parsed.attachments.length > 0 && (
                  <div className="msg-attachments">
                    {parsed.attachments.map((att) => {
                      const safeName = sanitizeUntrustedText(att.filename).trim() || "file";
                      const prevUrl = previewUrls[att.attachment_id];
                      const safePreview = prevUrl && SAFE_FRAME_RE.test(prevUrl) ? prevUrl : null;
                      return (
                        <div key={att.attachment_id} className="attachment-card popout-attachment-card">
                          {safePreview && (
                            <img className="attachment-preview-img popout-att-preview" src={safePreview} alt={safeName} />
                          )}
                          <div className="popout-att-meta">
                            <span style={{ fontWeight: 600, fontSize: "0.84em" }}>{safeName}</span>
                            <span className="muted" style={{ fontSize: "0.74em" }}>
                              {formatByteSize(att.size_bytes)}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="icon-btn"
                            title={`Save ${safeName}`}
                            aria-label={`Save ${safeName}`}
                            onClick={() => {
                              setError(null);
                              void invoke("popout_save_attachment", {
                                attachmentId: att.attachment_id,
                                suggestedFilename: safeName,
                              }).catch((err) => setError(err instanceof Error ? err.message : String(err)));
                            }}
                          >
                            <IconDownload size={14} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
                {parsed.poll && (
                  <div className="poll-card">
                    <div className="poll-question">Poll: {parsed.poll.question}</div>
                    <div className="muted" style={{ fontSize: "0.76em" }}>
                      {parsed.poll.options.length} options · {parsed.poll.totalVotes}{" "}
                      {parsed.poll.totalVotes === 1 ? "vote" : "votes"} ·{" "}
                      {parsed.poll.closed ? "Closed" : "Open"}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="composer-wrap" style={{ position: "relative" }}>
        {showEmojiPicker && (
          <EmojiPicker
            customEmojis={customEmojisMap}
            onSelect={(token) => {
              setDraft((prev) => `${prev}${token}`);
              requestAnimationFrame(() => {
                resizeComposer();
                textareaRef.current?.focus();
              });
            }}
            onClose={() => setShowEmojiPicker(false)}
          />
        )}
        {error && (
          <div className="alert alert-danger" style={{ marginBottom: "6px" }}>
            {error}
          </div>
        )}
        {(replyTo || editingMsg) && (
          <div className="popout-composer-banner">
            <span>
              {editingMsg
                ? "Editing message"
                : `Replying to ${replyTo?.author_name ?? "message"}`}
            </span>
            <button
              type="button"
              className="icon-btn"
              aria-label="Cancel reply or edit"
              onClick={() => {
                setReplyTo(null);
                setEditingMsg(null);
                setDraft("");
              }}
            >
              <IconClose size={12} />
            </button>
          </div>
        )}
        <div className="composer-box">
          <div style={{ display: "flex", alignItems: "flex-end", gap: "6px" }}>
            <button
              type="button"
              className="icon-btn"
              title="Attach encrypted file"
              aria-label="Attach encrypted file"
              onClick={() => pickFile("encrypted")}
            >
              <IconPaperclip size={15} />
            </button>
            <textarea
              ref={textareaRef}
              className="composer-textarea"
              rows={1}
              aria-label={`Message ${title}`}
              placeholder={editingMsg ? "Edit message…" : `Message ${title}...`}
              value={draft}
              onInput={(e) => {
                setDraft((e.target as HTMLTextAreaElement).value);
                resizeComposer();
              }}
              onKeyDown={(e) => {
                if (e.isComposing) return;
                if (e.key === "Escape" && (replyTo || editingMsg)) {
                  e.preventDefault();
                  setReplyTo(null);
                  setEditingMsg(null);
                  setDraft("");
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
            <button
              type="button"
              className="icon-btn"
              title="Insert emoji"
              aria-label="Insert emoji"
              onClick={() => setShowEmojiPicker((v) => !v)}
            >
              <IconSmile size={15} />
            </button>
            <button
              type="button"
              className="btn primary sm"
              onClick={() => void submit()}
              disabled={!draft.trim() || sending}
              aria-label={editingMsg ? "Save edit" : "Send message"}
            >
              <IconSend size={14} />
            </button>
          </div>
          <div className="composer-hint">
            {editingMsg ? "Enter to save · Esc to cancel" : "Enter to send · Shift+Enter for new line"}
          </div>
        </div>
      </div>
    </div>
  );
}
