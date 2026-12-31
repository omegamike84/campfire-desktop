import { useEffect, useRef, useState } from "preact/hooks";
import type { AccountRuntimeState } from "../services/accountManager";
import { userInitials } from "../services/avatarCache";
import type { ChannelTraceView, ConversationRef, InspectorTab, RemoteActivity, SearchHit } from "../types";
import { sanitizeSingleLineText } from "../utils/chatFormat";
import { IconGamepad, IconPin, IconSearch, IconShield, IconTrash, IconUsers } from "./Icons";

interface MemberRow {
  userId: string;
  name: string;
  role: string;
  presence: string;
  isBot?: boolean;
}

const TRACE_KIND_LABELS: Record<string, string> = {
  pin_note: "Note",
  note: "Note",
  pin_image: "Image",
  image: "Image",
  audio_postcard: "Audio",
  audio: "Audio",
};

function formatRoleLabel(role: string): string {
  const r = role.trim().toLowerCase();
  if (!r) return "Member";
  if (r === "mod") return "Moderator";
  return r.charAt(0).toUpperCase() + r.slice(1).replaceAll("_", " ");
}

const SAFE_TRACE_IMG_RE = /^data:image\/(png|jpeg|webp);base64,/i;
const SAFE_TRACE_AUDIO_RE = /^data:audio\/(webm|ogg|mp4|mpeg|wav);base64,/i;

interface InspectorDrawerProps {
  open?: boolean;
  activeTab: InspectorTab;
  conversation: ConversationRef | null;
  account?: AccountRuntimeState;
  members: MemberRow[];
  remoteActivities?: Map<string, RemoteActivity>;
  traces: ChannelTraceView[];
  searchHits: SearchHit[];
  searchScope: "channel" | "server" | "all";
  onChangeTab: (tab: InspectorTab) => void;
  onChangeSearchScope: (scope: "channel" | "server" | "all") => void;
  onRunSearch: (query: string) => Promise<void>;
  onSelectSearchHit: (hit: SearchHit) => void;
  onPostNoteTrace: (text: string) => Promise<void>;
  onPostImageTrace: (file: File) => Promise<void>;
  onPostAudioTrace: (bytes: Uint8Array, mime: string) => Promise<void>;
  onDeleteTrace: (traceId: string) => Promise<void>;
  onOpenDmWithMember: (userId: string, name: string) => void;
  onVerifyMember: (userId: string, name: string) => void;
}

export function InspectorDrawer({
  open = true,
  activeTab,
  conversation,
  account,
  members,
  remoteActivities,
  traces,
  searchHits,
  searchScope,
  onChangeTab,
  onChangeSearchScope,
  onRunSearch,
  onSelectSearchHit,
  onPostNoteTrace,
  onPostImageTrace,
  onPostAudioTrace,
  onDeleteTrace,
  onOpenDmWithMember,
  onVerifyMember,
}: InspectorDrawerProps) {
  const [noteText, setNoteText] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (recTimerRef.current !== null) {
        window.clearTimeout(recTimerRef.current);
        recTimerRef.current = null;
      }
      const rec = mediaRecRef.current;
      if (rec && rec.state === "recording") {
        rec.ondataavailable = null;
        rec.onstop = null;
        try {
          rec.stop();
        } catch {
          // ignore
        }
      }
      mediaRecRef.current = null;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, []);

  const stopRecordingTracks = () => {
    if (recTimerRef.current !== null) {
      window.clearTimeout(recTimerRef.current);
      recTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  const toggleAudioPostcard = async () => {
    setTraceError(null);
    if (recording && mediaRecRef.current) {
      try {
        mediaRecRef.current.stop();
      } catch {
        stopRecordingTracks();
      }
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      rec.onstop = async () => {
        stopRecordingTracks();
        mediaRecRef.current = null;
        if (!mountedRef.current) return;
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (bytes.byteLength > 0) {
          try {
            await onPostAudioTrace(bytes, blob.type || "audio/webm");
          } catch (err) {
            if (mountedRef.current) {
              setTraceError(err instanceof Error ? err.message : String(err));
            }
          }
        }
      };
      mediaRecRef.current = rec;
      rec.start();
      setRecording(true);
      recTimerRef.current = window.setTimeout(() => {
        if (rec.state === "recording") {
          rec.stop();
          if (mountedRef.current) setRecording(false);
        }
      }, 15_000);
    } catch (err) {
      stopRecordingTracks();
      setRecording(false);
      setTraceError(err instanceof Error ? `Microphone unavailable: ${err.message}` : "Microphone unavailable.");
    }
  };

  return (
    <aside className={`inspector-drawer${open ? " open" : ""}`} aria-label="Inspector">
      <div className="inspector-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "members"}
          className={`inspector-tab ${activeTab === "members" ? "active" : ""}`}
          onClick={() => onChangeTab("members")}
        >
          <IconUsers size={14} /> Members
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "traces"}
          className={`inspector-tab ${activeTab === "traces" ? "active" : ""}`}
          onClick={() => onChangeTab("traces")}
        >
          <IconPin size={14} /> Traces
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "search"}
          className={`inspector-tab ${activeTab === "search" ? "active" : ""}`}
          onClick={() => onChangeTab("search")}
        >
          <IconSearch size={14} /> Search
        </button>
      </div>

      <div className="inspector-body">
        {activeTab === "members" && (
          <>
            {members.length === 0 && <div className="muted" style={{ fontSize: "0.84em" }}>No members loaded.</div>}
            {members.map((m) => {
              const act = account ? remoteActivities?.get(`${account.accountKey}::${m.userId}`) : undefined;
              const actTitle = act ? sanitizeSingleLineText(act.title) : "";
              return (
                <div key={m.userId} className="nav-row">
                  <span className="avatar sm">
                    {userInitials(m.name)}
                    <span className={`presence-dot ${m.presence || "offline"}`} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="nav-row-label" style={{ color: "var(--cf-text-primary)", display: "flex", alignItems: "center", gap: "6px" }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.name}</span>
                      {m.isBot && (
                        <span className="trust-pill archived" style={{ fontSize: "0.68em", padding: "1px 5px" }}>
                          Bot
                        </span>
                      )}
                    </div>
                    {actTitle ? (
                      <div className="nav-activity">
                        <IconGamepad size={11} /> Playing {actTitle}
                      </div>
                    ) : (
                      <div className="muted" style={{ fontSize: "0.72em" }}>{formatRoleLabel(m.role)}</div>
                    )}
                  </div>
                  {(!account?.payload.user_id || m.userId.toLowerCase() !== account.payload.user_id.toLowerCase()) && (
                    <>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Verify Fingerprint"
                        aria-label={`Verify fingerprint for ${m.name}`}
                        onClick={() => onVerifyMember(m.userId, m.name)}
                      >
                        <IconShield size={14} />
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        aria-label={`Start direct message with ${m.name}`}
                        onClick={() => onOpenDmWithMember(m.userId, m.name)}
                      >
                        DM
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </>
        )}

        {activeTab === "traces" && (
          <>
            {!conversation && (
              <div className="muted" style={{ fontSize: "0.84em" }}>Open a channel to pin traces.</div>
            )}
            {traceError && <div className="alert alert-danger">{traceError}</div>}
            {conversation && (
              <div className="trace-card">
                <textarea
                  className="textarea"
                  rows={2}
                  aria-label="Encrypted note text"
                  placeholder="Pin an encrypted note..."
                  value={noteText}
                  onInput={(e) => setNoteText((e.target as HTMLTextAreaElement).value)}
                />
                <div className="pill-row">
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={busy || !noteText.trim()}
                    onClick={async () => {
                      setBusy(true);
                      setTraceError(null);
                      try {
                        await onPostNoteTrace(noteText.trim());
                        setNoteText("");
                      } catch (err) {
                        setTraceError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Pin Note
                  </button>
                  <button type="button" className="btn sm" disabled={busy} onClick={() => imgInputRef.current?.click()}>
                    Pin Image
                  </button>
                  <button
                    type="button"
                    className={`btn sm ${recording ? "danger" : ""}`}
                    onClick={() => void toggleAudioPostcard()}
                  >
                    {recording ? "Stop 15s" : "Audio 15s"}
                  </button>
                  <input
                    ref={imgInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    aria-label="Select image to pin"
                    className="sr-only"
                    onChange={(e) => {
                      const f = (e.target as HTMLInputElement).files?.[0];
                      if (f) {
                        setBusy(true);
                        setTraceError(null);
                        void onPostImageTrace(f)
                          .catch((err) => setTraceError(err instanceof Error ? err.message : String(err)))
                          .finally(() => setBusy(false));
                      }
                      (e.target as HTMLInputElement).value = "";
                    }}
                  />
                </div>
              </div>
            )}

            {traces.length === 0 && conversation && (
              <div className="muted" style={{ fontSize: "0.84em" }}>No active traces in this channel.</div>
            )}
            {traces.map((tr) => {
              const kindLabel = TRACE_KIND_LABELS[tr.trace_kind] ?? "Trace";
              const safeImg = tr.blob_url && SAFE_TRACE_IMG_RE.test(tr.blob_url) ? tr.blob_url : null;
              const safeAudio = tr.blob_url && SAFE_TRACE_AUDIO_RE.test(tr.blob_url) ? tr.blob_url : null;
              return (
                <div key={tr.id} className="trace-card">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                    <div className="row-start" style={{ gap: "6px" }}>
                      <span className="nav-tag">{kindLabel}</span>
                      {tr.verified === false && (
                        <span className="trust-pill danger" title="Trace signature could not be verified">
                          Signature Unverified
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="icon-btn danger"
                      title="Delete trace"
                      aria-label="Delete trace"
                      onClick={() => {
                        setTraceError(null);
                        void onDeleteTrace(tr.id).catch((err) =>
                          setTraceError(err instanceof Error ? err.message : String(err)),
                        );
                      }}
                    >
                      <IconTrash size={13} />
                    </button>
                  </div>
                  {safeImg && <img className="trace-media-img" src={safeImg} alt={tr.text || "Pinned image"} />}
                  {safeAudio && (
                    <audio
                      className="trace-media-audio"
                      controls
                      src={safeAudio}
                      preload="metadata"
                      aria-label={tr.text || "Pinned audio message"}
                    />
                  )}
                  <div style={{ fontSize: "0.86em", whiteSpace: "pre-wrap" }}>{tr.text || "(media trace)"}</div>
                  <div className="muted" style={{ fontSize: "0.72em" }}>
                    {tr.author_name}
                  </div>
                </div>
              );
            })}
          </>
        )}

        {activeTab === "search" && (
          <>
            <form
              style={{ display: "flex", flexDirection: "column", gap: "6px" }}
              onSubmit={(e) => {
                e.preventDefault();
                void onRunSearch(searchQuery);
              }}
            >
              <select
                className="select"
                aria-label="Search scope"
                value={searchScope}
                onChange={(e) => onChangeSearchScope((e.target as HTMLSelectElement).value as "channel" | "server" | "all")}
              >
                <option value="channel">This Channel</option>
                <option value="server">This Server</option>
                <option value="all">All Accounts</option>
              </select>
              <div style={{ display: "flex", gap: "6px" }}>
                <input
                  type="search"
                  className="input"
                  aria-label="Search local message history"
                  placeholder="Encrypted local search..."
                  value={searchQuery}
                  onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
                />
                <button type="submit" className="btn sm primary">
                  Go
                </button>
              </div>
            </form>

            {searchHits.length === 0 && (
              <div className="muted" style={{ fontSize: "0.82em" }}>
                Search runs strictly over your locally decrypted SQLite cache.
              </div>
            )}
            {searchHits.map((hit) => (
              <button
                key={`${hit.account_key}:${hit.channel_id}:${hit.message_id}`}
                type="button"
                className="trace-card"
                style={{ textAlign: "left" }}
                onClick={() => onSelectSearchHit(hit)}
              >
                <div style={{ fontWeight: 600, fontSize: "0.84em" }}>{hit.author_name}</div>
                <div style={{ fontSize: "0.82em" }}>{hit.snippet}</div>
                <div className="muted" style={{ fontSize: "0.7em" }}>
                  {new Date(hit.created_at).toLocaleString()}
                </div>
              </button>
            ))}
          </>
        )}
      </div>
    </aside>
  );
}
