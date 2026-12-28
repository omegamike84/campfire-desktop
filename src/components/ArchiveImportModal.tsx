import { useRef, useState } from "preact/hooks";
import {
  MAX_ARCHIVE_FILE_BYTES,
  parseArchiveFile,
  type ArchiveImportProgress,
  type ArchiveParseResult,
} from "../services/archiveImporter";
import { useEscapeKey, useModalFocusTrap } from "../utils/modal";
import { IconClose } from "./Icons";

interface ArchiveImportModalProps {
  channelTitle: string;
  onImport: (
    parsed: ArchiveParseResult,
    signal: AbortSignal,
    onProgress: (p: ArchiveImportProgress) => void,
  ) => Promise<ArchiveImportProgress>;
  onClose: () => void;
}

export function ArchiveImportModal({ channelTitle, onImport, onClose }: ArchiveImportModalProps) {
  const abortRef = useRef<AbortController | null>(null);
  const [parsed, setParsed] = useState<ArchiveParseResult | null>(null);
  const [progress, setProgress] = useState<ArchiveImportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [completed, setCompleted] = useState(false);

  const requestClose = () => {
    if (busy && !confirmCancel) {
      setConfirmCancel(true);
      return;
    }
    abortRef.current?.abort();
    onClose();
  };
  const cardRef = useRef<HTMLDivElement | null>(null);
  useEscapeKey(requestClose);
  useModalFocusTrap(cardRef, true);

  const onFile = async (e: Event) => {
    setError(null);
    setProgress(null);
    setCompleted(false);
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > MAX_ARCHIVE_FILE_BYTES) {
      setParsed(null);
      setError(`Archive file exceeds maximum allowed size (${MAX_ARCHIVE_FILE_BYTES / (1024 * 1024)} MiB).`);
      return;
    }
    try {
      const text = await file.text();
      setParsed(parseArchiveFile(file.name, text));
    } catch (err) {
      setParsed(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const startImport = async () => {
    if (!parsed || parsed.messages.length === 0) return;
    setBusy(true);
    setConfirmCancel(false);
    setCompleted(false);
    setError(null);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const result = await onImport(parsed, ac.signal, (p) => setProgress(p));
      setProgress(result);
      setCompleted(!ac.signal.aborted);
      if (result.failed > 0) {
        setError(
          `${result.failed} message${result.failed === 1 ? "" : "s"} failed to import${result.lastError ? `: ${result.lastError}` : "."}`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setConfirmCancel(false);
    }
  };

  const pct = progress && progress.total > 0 ? Math.round(((progress.done + progress.failed) / progress.total) * 100) : 0;

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Import Archive into #${channelTitle}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div ref={cardRef} className="modal-card">
        <div className="modal-header">
          <span className="modal-title">Import Archive into #{channelTitle}</span>
          <button type="button" className="icon-btn" onClick={requestClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <div className="modal-body">
          <p className="muted" style={{ margin: 0, fontSize: "0.86em" }}>
            Select a Discord JSON/CSV export or Matrix JSON room export (up to 10 MiB / 10,000 messages). Messages are sanitized locally and re-encrypted with the channel key as <code>[Archived]</code> envelopes.
          </p>
          <input type="file" accept=".json,.csv" aria-label="Select archive file" onChange={onFile} disabled={busy} />
          {parsed && (
            <div className="trace-card">
              <div><strong>Platform:</strong> {parsed.platform === "discord" ? "Discord" : "Matrix"}</div>
              <div><strong>Source channel:</strong> {parsed.channelName}</div>
              <div><strong>Messages ready:</strong> {parsed.messages.length} ({parsed.skipped} skipped)</div>
            </div>
          )}
          {progress && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <div className="muted" style={{ fontSize: "0.82em" }}>
                Imported {progress.done} of {progress.total} ({progress.failed} failed)
              </div>
            </div>
          )}
          {completed && progress && (
            <div className={`alert ${progress.failed > 0 ? "alert-warning" : ""}`}>
              Import complete: {progress.done} imported{progress.failed > 0 ? `, ${progress.failed} failed` : ""}.
            </div>
          )}
          {confirmCancel && (
            <div className="alert alert-warning row-between">
              <span>Stop import in progress?</span>
              <div className="row-start">
                <button type="button" className="btn sm" onClick={() => setConfirmCancel(false)}>
                  Keep Importing
                </button>
                <button type="button" className="btn sm danger" onClick={requestClose}>
                  Stop & Close
                </button>
              </div>
            </div>
          )}
          {error && <div className="alert alert-danger">{error}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={requestClose}>
            {busy ? "Cancel Import" : "Close"}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy || !parsed || parsed.messages.length === 0}
            onClick={startImport}
          >
            {busy ? "Importing..." : "Encrypt & Import"}
          </button>
        </div>
      </div>
    </div>
  );
}
