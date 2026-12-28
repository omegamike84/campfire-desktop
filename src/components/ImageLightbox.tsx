import { useEscapeKey } from "../utils/modal";
import { IconClose, IconDownload } from "./Icons";

interface ImageLightboxProps {
  src: string;
  filename: string;
  onDownload?: () => void;
  onClose: () => void;
}

const SAFE_IMAGE_SRC_RE = /^(blob:|data:image\/(png|jpeg|webp);base64,)/i;

export function ImageLightbox({ src, filename, onDownload, onClose }: ImageLightboxProps) {
  useEscapeKey(onClose);
  const safeSrc = SAFE_IMAGE_SRC_RE.test(src) ? src : null;
  return (
    <div className="modal-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label={filename}>
      <div
        style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "10px" }}
        onClick={(e) => e.stopPropagation()}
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
