import type { MediaState } from "../types";
import { getVoiceDockStatus } from "../utils/mediaStatus";
import {
  IconHeadphonesOff,
  IconLock,
  IconMic,
  IconMicOff,
  IconPhoneOff,
  IconScreenShare,
  IconVideo,
  IconVideoOff,
  IconVolume,
} from "./Icons";

interface VoiceDockProps {
  media: MediaState;
  className?: string;
  onFocusStage: () => void;
  onToggleMic: () => void;
  onToggleDeafen: () => void;
  onToggleCam: () => void;
  onToggleScreenShare: () => void;
  onDisconnect: () => void;
}

export function VoiceDock({
  media,
  className,
  onFocusStage,
  onToggleMic,
  onToggleDeafen,
  onToggleCam,
  onToggleScreenShare,
  onDisconnect,
}: VoiceDockProps) {
  if (media.status === "idle") return null;

  const dockStatus = getVoiceDockStatus(media);
  const subText = media.deafened
    ? "Deafened"
    : media.inputMode === "push_to_talk"
      ? media.pttPressed
        ? "PTT active"
        : "PTT ready"
      : media.micEnabled
        ? "Mic on"
        : "Muted";
  const infoTooltip = media.e2eeBlockedReason || media.error || "Focus call stage";

  return (
    <div
      className={`voice-dock${className ? ` ${className}` : ""}`}
      role="region"
      aria-label="Active voice and video call"
    >
      <button
        type="button"
        className="voice-dock-info"
        onClick={onFocusStage}
        title={infoTooltip}
      >
        <span className={`voice-dock-status${dockStatus.tone === "ok" ? " ok" : dockStatus.tone === "err" ? " err" : ""}`}>
          <IconLock size={11} />
          {dockStatus.text}
        </span>
        <span className="voice-dock-title">{media.title || "Call"}</span>
        <span className="voice-dock-sub">{subText}</span>
      </button>

      <div className="voice-dock-actions">
        <button
          type="button"
          className={`icon-btn${!media.micEnabled ? " danger" : ""}`}
          title={media.micEnabled ? "Mute microphone" : "Unmute microphone"}
          aria-label={media.micEnabled ? "Mute microphone" : "Unmute microphone"}
          aria-pressed={!media.micEnabled}
          onClick={onToggleMic}
        >
          {media.micEnabled ? <IconMic size={14} /> : <IconMicOff size={14} />}
        </button>
        <button
          type="button"
          className={`icon-btn${media.deafened ? " danger" : ""}`}
          title={media.deafened ? "Undeafen" : "Deafen"}
          aria-label={media.deafened ? "Undeafen" : "Deafen"}
          aria-pressed={media.deafened}
          onClick={onToggleDeafen}
        >
          {media.deafened ? <IconHeadphonesOff size={14} /> : <IconVolume size={14} />}
        </button>
        <button
          type="button"
          className={`icon-btn${media.camEnabled ? " active" : ""}`}
          title={media.camEnabled ? "Turn camera off" : "Turn camera on"}
          aria-label={media.camEnabled ? "Turn camera off" : "Turn camera on"}
          aria-pressed={media.camEnabled}
          onClick={onToggleCam}
        >
          {media.camEnabled ? <IconVideo size={14} /> : <IconVideoOff size={14} />}
        </button>
        <button
          type="button"
          className={`icon-btn${media.screenSharing ? " active" : ""}`}
          title={media.screenSharing ? "Stop screen share" : "Share screen"}
          aria-label={media.screenSharing ? "Stop screen share" : "Share screen"}
          aria-pressed={media.screenSharing}
          onClick={onToggleScreenShare}
        >
          <IconScreenShare size={14} />
        </button>
        <button
          type="button"
          className="icon-btn danger"
          title="Disconnect"
          aria-label="Disconnect from call"
          onClick={onDisconnect}
        >
          <IconPhoneOff size={14} />
        </button>
      </div>
    </div>
  );
}
