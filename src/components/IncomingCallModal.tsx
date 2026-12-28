import { useEffect, useRef } from "preact/hooks";
import { userInitials } from "../services/avatarCache";
import type { IncomingCallInfo } from "../types";
import { useEscapeKey } from "../utils/modal";
import { IconPhone, IconPhoneOff, IconVideo } from "./Icons";

interface IncomingCallModalProps {
  call: IncomingCallInfo;
  avatarUrl?: string;
  onAcceptAudio: () => void;
  onAcceptVideo: () => void;
  onDecline: () => void;
}

export function IncomingCallModal({
  call,
  avatarUrl,
  onAcceptAudio,
  onAcceptVideo,
  onDecline,
}: IncomingCallModalProps) {
  useEscapeKey(onDecline);
  const audioBtnRef = useRef<HTMLButtonElement | null>(null);
  const videoBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const target = call.callType === "video" ? videoBtnRef.current : audioBtnRef.current;
    target?.focus();
  }, [call.callId, call.callType]);

  const isVideo = call.callType === "video";

  return (
    <div
      className="modal-overlay"
      role="alertdialog"
      aria-modal="true"
      aria-label={`Incoming ${call.callType} call from ${call.callerName}`}
    >
      <div className="modal-card incoming-call-card" onClick={(e) => e.stopPropagation()}>
        <div className="incoming-call-body">
          <div className="incoming-call-avatar-ring">
            <span className="avatar lg incoming-call-avatar">
              {avatarUrl ? (
                <img src={avatarUrl} alt={call.callerName} />
              ) : (
                userInitials(call.callerName)
              )}
            </span>
          </div>
          <div className="incoming-call-title">{call.callerName}</div>
          <div className="row-start" style={{ justifyContent: "center", gap: "6px" }}>
            <span className="nav-tag">{call.serverName}</span>
            {call.isFederated && <span className="nav-tag">Federated</span>}
            {call.isGroup && <span className="nav-tag">Group DM</span>}
          </div>
          <div className="muted" style={{ fontSize: "0.86em" }}>
            Incoming encrypted {isVideo ? "video" : "audio"} call…
          </div>
          <div className="muted" style={{ fontSize: "0.74em" }}>
            Press Esc to decline
          </div>
        </div>

        <div className="incoming-call-actions">
          <button
            type="button"
            className="btn danger"
            aria-label="Decline call"
            onClick={onDecline}
          >
            <IconPhoneOff size={16} /> Decline
          </button>
          <button
            ref={audioBtnRef}
            type="button"
            className={isVideo ? "btn" : "btn primary"}
            aria-label="Accept audio call"
            onClick={onAcceptAudio}
          >
            <IconPhone size={16} /> Audio
          </button>
          <button
            ref={videoBtnRef}
            type="button"
            className={isVideo ? "btn primary" : "btn"}
            aria-label="Accept video call"
            onClick={onAcceptVideo}
          >
            <IconVideo size={16} /> Video
          </button>
        </div>
      </div>
    </div>
  );
}
