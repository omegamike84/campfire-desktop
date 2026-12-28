import { useRef, useState } from "preact/hooks";
import { useEscapeKey, useModalFocusTrap } from "../utils/modal";
import { IconClose, IconShield } from "./Icons";

export function formatSafetyCode(hex: string): string {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  const chunks: string[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    chunks.push(clean.slice(i, i + 4));
  }
  return chunks.join(" ");
}

interface FingerprintModalProps {
  peerName: string;
  fingerprint: string;
  oldFingerprint?: string;
  isKeyChange?: boolean;
  alreadyVerified?: boolean;
  onMarkVerified?: () => Promise<void>;
  onRepin?: () => Promise<void>;
  onClose: () => void;
}

export function FingerprintModal({
  peerName,
  fingerprint,
  oldFingerprint,
  isKeyChange = false,
  alreadyVerified = false,
  onMarkVerified,
  onRepin,
  onClose,
}: FingerprintModalProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  useEscapeKey(onClose);
  useModalFocusTrap(cardRef, true);
  const [confirmStep, setConfirmStep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAction = async () => {
    setBusy(true);
    setError(null);
    try {
      if (isKeyChange && onRepin) {
        if (!confirmStep) {
          setConfirmStep(true);
          setBusy(false);
          return;
        }
        await onRepin();
      } else if (onMarkVerified) {
        await onMarkVerified();
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={isKeyChange ? `Key Changed: ${peerName}` : `Safety Fingerprint: ${peerName}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={cardRef} className="modal-card">
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <IconShield />
            <span className="modal-title">
              {isKeyChange ? `Key Changed: ${peerName}` : `Safety Fingerprint: ${peerName}`}
            </span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <div className="modal-body">
          {error && <div className="alert alert-danger">{error}</div>}
          {isKeyChange && (
            <div className="trust-pill warning" style={{ alignSelf: "flex-start" }}>
              Verify out-of-band before re-pinning this peer identity key.
            </div>
          )}
          {alreadyVerified && !isKeyChange && (
            <div className="trust-pill verified" style={{ alignSelf: "flex-start" }}>
              ✓ Verified
            </div>
          )}
          {oldFingerprint && (
            <div className="field">
              <span className="field-label">Previously Pinned</span>
              <div className="fingerprint-grid">{oldFingerprint}</div>
            </div>
          )}
          <div className="field">
            <span className="field-label">{isKeyChange ? "New Fingerprint" : "Fingerprint (SHA-384)"}</span>
            <div className="fingerprint-grid">{fingerprint}</div>
          </div>
          {confirmStep && (
            <p className="text-warning" style={{ margin: 0, fontSize: "0.86em" }}>
              Confirm you compared this fingerprint directly with {peerName} before updating the TOFU pin.
            </p>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          {(isKeyChange ? onRepin : onMarkVerified) && (
            <button
              type="button"
              className={`btn ${isKeyChange ? "danger" : "primary"}`}
              disabled={busy}
              onClick={handleAction}
            >
              {isKeyChange
                ? confirmStep
                  ? "Confirm Re-Pin Key"
                  : "I Verified — Re-Pin"
                : alreadyVerified
                  ? "Re-Confirm Verified"
                  : "Mark as Verified"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
