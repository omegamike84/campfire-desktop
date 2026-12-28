import { useRef, useState } from "preact/hooks";
import { useEscapeKey, useModalFocusTrap } from "../utils/modal";
import { IconClose, IconPlus } from "./Icons";

interface PollModalProps {
  onCreate: (question: string, options: string[], multiSelect: boolean) => Promise<void>;
  onClose: () => void;
}

export function PollModal({ onCreate, onClose }: PollModalProps) {
  const formRef = useRef<HTMLFormElement | null>(null);
  useEscapeKey(onClose);
  useModalFocusTrap(formRef, true);
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState(["", ""]);
  const [multiSelect, setMultiSelect] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: Event) => {
    e.preventDefault();
    setError(null);
    const cleaned = options.map((o) => o.trim()).filter(Boolean);
    if (!question.trim()) {
      setError("Enter a poll question.");
      return;
    }
    if (cleaned.length < 2) {
      setError("Provide at least 2 options.");
      return;
    }
    setBusy(true);
    try {
      await onCreate(question.trim(), cleaned, multiSelect);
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
      aria-label="Create Encrypted Poll"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form ref={formRef} className="modal-card" onSubmit={submit}>
        <div className="modal-header">
          <span className="modal-title">Create Encrypted Poll</span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <div className="modal-body">
          <label className="field">
            <span className="field-label">Question</span>
            <input
              type="text"
              className="input"
              value={question}
              onInput={(e) => setQuestion((e.target as HTMLInputElement).value)}
              placeholder="What should we do tonight?"
              autoFocus
            />
          </label>
          {options.map((opt, idx) => (
            <label key={idx} className="field">
              <span className="field-label">Option {idx + 1}</span>
              <input
                type="text"
                className="input"
                value={opt}
                onInput={(e) => {
                  const next = [...options];
                  next[idx] = (e.target as HTMLInputElement).value;
                  setOptions(next);
                }}
                placeholder={`Choice ${idx + 1}`}
              />
            </label>
          ))}
          {options.length < 8 && (
            <button type="button" className="btn sm" onClick={() => setOptions([...options, ""])}>
              <IconPlus size={14} /> Add Option
            </button>
          )}
          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.88em" }}>
            <input
              type="checkbox"
              checked={multiSelect}
              onChange={(e) => setMultiSelect((e.target as HTMLInputElement).checked)}
            />
            Allow multiple selections
          </label>
          {error && <div className="text-danger">{error}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? "Creating..." : "Create Poll"}
          </button>
        </div>
      </form>
    </div>
  );
}
