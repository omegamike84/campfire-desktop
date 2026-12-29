import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ComponentType } from "preact";
import { useModalFocusTrap } from "../utils/modal";

interface LazyModalProps<P extends Record<string, any>> {
  loader: () => Promise<ComponentType<P>>;
  componentProps: P;
  label?: string;
  onClose?: () => void;
}

/**
 * Zero-dependency Preact dynamic import() wrapper so heavy modals
 * (`SettingsModal`, `AdminModal`) compile into separate async Vite chunks.
 */
export function LazyModal<P extends Record<string, any>>({
  loader,
  componentProps,
  label = "Loading…",
  onClose,
}: LazyModalProps<P>) {
  const [Comp, setComp] = useState<ComponentType<P> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(dialogRef, Boolean(!Comp || err));

  const retry = useCallback(() => {
    setErr(null);
    setComp(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loader()
      .then((Loaded) => {
        if (!cancelled) setComp(() => Loaded);
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [loader, attempt]);

  useEffect(() => {
    if (Comp || !onClose) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [Comp, onClose]);

  if (err) {
    return (
      <div
        className="modal-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose?.();
        }}
      >
        <div
          ref={dialogRef}
          className="modal-card"
          role="dialog"
          aria-modal="true"
          aria-label="Failed to load dialog"
          style={{ padding: "20px", maxWidth: "420px", display: "flex", flexDirection: "column", gap: "12px" }}
        >
          <div className="alert alert-danger" role="alert">
            Failed to load dialog: {err}
          </div>
          <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
            <button type="button" className="btn sm" onClick={retry}>
              Retry
            </button>
            {onClose && (
              <button type="button" className="btn ghost sm" onClick={onClose}>
                Close
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
  if (!Comp) {
    return (
      <div
        className="modal-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose?.();
        }}
      >
        <div
          ref={dialogRef}
          className="modal-card"
          role="dialog"
          aria-modal="true"
          aria-live="polite"
          style={{ padding: "24px", textAlign: "center", minWidth: "240px" }}
        >
          <span className="muted">{label}</span>
        </div>
      </div>
    );
  }
  return <Comp {...componentProps} />;
}
