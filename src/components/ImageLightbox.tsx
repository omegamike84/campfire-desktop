import { useRef } from "preact/hooks";
import { useEscapeKey, useModalFocusTrap } from "../utils/modal";
import { IconClose, IconDownload } from "./Icons";

interface ImageLightboxProps {
  src: string;
  filename: string;
  onDownload?: () => void;
  onClose: () => void;
}

const SAFE_IMAGE_SRC_RE = /^(blob:|data:image\/(png|jpeg|webp);base64,)/i;

export function ImageLightbox({ src, filename, onDownload, onClose }: ImageLightboxProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  useEscapeKey(onClose);
  useModalFocusTrap(cardRef, true);
  const safeSrc = SAFE_IMAGE_SRC_RE.test(src) ? src : null;
  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={filename}
    >
      <div
        ref={cardRef}
        style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "10px" }}
      >
        {safeSrc ? (
          <img className="lightbox-img" src={safeSrc} alt={filename} />
        ) : (
          <div className="alert alert-danger">Image preview blocked (unsupported media URL).</div>
        )}
        <div className="pill-row">
          <span className="muted">{filename}</span>
          {onDownload && (
            <button type="button" className="btn sm" onClick={onDownload}>
              <IconDownload size={14} /> Download
            </button>
          )}
          <button type="button" className="btn sm" onClick={onClose}>
            <IconClose size={14} /> Close
          </button>
        </div>
      </div>
    </div>
  );
}
