import { useId, useRef } from "preact/hooks";
import { useEscapeKey, useModalFocusTrap } from "../utils/modal";

interface ConfirmModalProps {
  title: string;
  body: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  title,
  body,
  confirmLabel = "Confirm",
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  useEscapeKey(onCancel);
  useModalFocusTrap(cardRef, true);
  const titleId = useId();
  const bodyId = useId();
  return (
    <div
      className="modal-overlay confirm-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={cardRef}
        className="modal-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
      >
        <div className="modal-header">
          <span id={titleId} className="modal-title">{title}</span>
        </div>
        <div className="modal-body">
          <p id={bodyId} style={{ margin: 0 }}>{body}</p>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={`btn ${danger ? "danger" : "primary"}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
