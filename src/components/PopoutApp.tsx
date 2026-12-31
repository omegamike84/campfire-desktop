import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "preact/hooks";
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
import { formatMessageTime, parseMessageBody, renderFormatNodes } from "./ChatView";
import { IconLock, IconSend, IconVideo } from "./Icons";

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
  const title = sanitizeSingleLineText(params.get("title") ?? (isStream ? "Stream" : "Chat")) || (isStream ? "Stream" : "Chat");

  const [messages, setMessages] = useState<CachedMessage[]>([]);
  const [streamInfo, setStreamInfo] = useState<StreamPopoutPayload | null>(null);
  const [hasBroadcastFrame, setHasBroadcastFrame] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const streamCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastBitmapRef = useRef<ImageBitmap | null>(null);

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
      // Request decrypted theme state immediately from main window (avoids plaintext localStorage).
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
    } else {
      void listen<{ accountKey: string; channelId: string; messages: CachedMessage[] }>(
        "popout-sync",
        (ev) => {
          if (ev.payload.accountKey === accountKey && ev.payload.channelId === channelId) {
            setMessages(ev.payload.messages);
          }
        },
      ).then((fn) => {
        if (cancelled) {
          fn();
          return;
        }
        unlisten = fn;
        void invoke("popout_request_sync").catch((err) => setError(String(err)));
      });
    }

    return () => {
      cancelled = true;
      unlisten?.();
      unlistenStream?.();
    };
  }, [accountKey, channelId, isStream, title]);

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

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      await invoke("popout_send_message", { text });
      setDraft("");
      requestAnimationFrame(() => resizeComposer());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="popout-shell">
      <header className="chat-header">
        <div className="chat-header-left">
          <IconLock size={14} className="muted" />
          <span className="chat-header-title">{title}</span>
        </div>
      </header>
      <div ref={feedRef} className="message-feed" role="log" aria-live="polite">
        {messages.slice(-60).map((m) => {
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
                </div>
                <div className="msg-body">
                  {renderFormatNodes(parseChatMessage(parsed.body || m.search_text), new Map(), m.message_id)}
                </div>
                {parsed.attachments && parsed.attachments.length > 0 && (
                  <div className="msg-attachments">
                    {parsed.attachments.map((att) => (
                      <div key={att.attachment_id} className="attachment-card">
                        <span style={{ fontWeight: 600, fontSize: "0.84em" }}>
                          Attachment: {sanitizeUntrustedText(att.filename).trim() || "file"}
                        </span>
                        <span className="muted" style={{ fontSize: "0.74em" }}>
                          {formatByteSize(att.size_bytes)}
                        </span>
                      </div>
                    ))}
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
      <div className="composer-wrap">
        {error && (
          <div className="alert alert-danger" style={{ marginBottom: "6px" }}>
            {error}
          </div>
        )}
        <div className="composer-box">
          <div style={{ display: "flex", alignItems: "flex-end", gap: "8px" }}>
            <textarea
              ref={textareaRef}
              className="composer-textarea"
              rows={1}
              aria-label={`Message ${title}`}
              placeholder={`Message ${title}...`}
              value={draft}
              onInput={(e) => {
                setDraft((e.target as HTMLTextAreaElement).value);
                resizeComposer();
              }}
              onKeyDown={(e) => {
                if (e.isComposing) return;
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button
              type="button"
              className="btn primary sm"
              onClick={() => void send()}
              disabled={!draft.trim() || sending}
              aria-label="Send message"
            >
              <IconSend size={14} />
            </button>
          </div>
          <div className="composer-hint">Enter to send · Shift+Enter for new line</div>
        </div>
      </div>
    </div>
  );
}
