import { useEscapeKey } from "../utils/modal";
import { IconClose } from "./Icons";

interface AdminModalProps {
  serverName: string;
  role: string;
  onClose: () => void;
}

export function AdminModal({ serverName, role, onClose }: AdminModalProps) {
  useEscapeKey(onClose);
  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={`Admin Panel — ${serverName}`} onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="modal-title">Admin Panel — {serverName}</span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <div className="modal-body">
          <div className="trust-pill archived" style={{ alignSelf: "flex-start" }}>
            Role: {role}
          </div>
          <p className="muted" style={{ margin: 0 }}>
            Full moderation, invites, roles, federation policy, bots/bridges, audit logs, and custom emoji management are coming soon.
          </p>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
