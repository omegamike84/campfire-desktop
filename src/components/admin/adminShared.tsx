import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { formatRoleLabel, normalizeRole } from "./adminHelpers";

export interface AdminBannerProps {
  kind: "error" | "success" | "info" | "warning";
  message: string;
  onDismiss?: () => void;
}

export function AdminBanner({ kind, message, onDismiss }: AdminBannerProps) {
  const palette =
    kind === "error"
      ? { bg: "var(--danger-soft)", border: "var(--cf-danger)", color: "var(--cf-danger)" }
      : kind === "success"
        ? { bg: "var(--success-soft)", border: "var(--cf-success)", color: "var(--cf-success)" }
        : kind === "warning"
          ? { bg: "var(--warning-soft)", border: "var(--cf-warning)", color: "var(--cf-warning)" }
          : { bg: "var(--accent-soft)", border: "var(--cf-accent)", color: "var(--cf-text-primary)" };
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      style={{
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "space-between",
        gap: "10px",
        padding: "8px 12px",
        borderRadius: "var(--radius-sm)",
        background: palette.bg,
        border: `1px solid ${palette.border}`,
        color: palette.color,
        fontSize: "0.88em",
      }}
    >
      <span style={{ wordBreak: "break-word" }}>{message}</span>
      {onDismiss && (
        <button
          type="button"
          className="btn sm"
          onClick={onDismiss}
          aria-label="Dismiss message"
          style={{ padding: "2px 6px", color: palette.color }}
        >
          Dismiss
        </button>
      )}
    </div>
  );
}

export function AdminSection({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: ComponentChildren;
  children: ComponentChildren;
}) {
  return (
    <section className="settings-section">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          flexWrap: "wrap",
        }}
      >
        <div>
          <div className="settings-section-title">{title}</div>
          {subtitle && (
            <div className="muted" style={{ fontSize: "0.83em", marginTop: "2px" }}>
              {subtitle}
            </div>
          )}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function AdminRoleBadge({ role }: { role: string }) {
  const norm = normalizeRole(role);
  const cls =
    norm === "owner" || norm === "admin"
      ? "verified"
      : norm === "moderator"
        ? "warning"
        : "archived";
  return <span className={`trust-pill ${cls}`}>{formatRoleLabel(norm)}</span>;
}

export function AdminCopyField({
  label,
  value,
  hint,
  monospace = true,
  onCopied,
}: {
  label: string;
  value: string;
  hint?: string;
  monospace?: boolean;
  onCopied?: (msg: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const fallbackCopy = (text: string): boolean => {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      ta.style.pointerEvents = "none";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  };

  const handleCopy = async () => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        ok = true;
      } else {
        ok = fallbackCopy(value);
      }
    } catch {
      ok = fallbackCopy(value);
    }

    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (ok) {
      setCopyFailed(false);
      setCopied(true);
      onCopied?.(`${label} copied to clipboard.`);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setCopied(false);
      }, 2000);
    } else {
      setCopied(false);
      setCopyFailed(true);
    }
  };

  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
        <input
          type="text"
          readOnly
          value={value}
          aria-label={label}
          style={{
            flex: 1,
            fontFamily: monospace ? "var(--font-mono)" : undefined,
            fontSize: "0.86em",
          }}
        />
        <button type="button" className="btn sm" onClick={handleCopy} aria-label={`Copy ${label}`}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {copyFailed && (
        <span style={{ fontSize: "0.8em", color: "var(--cf-danger)" }}>
          Clipboard access failed. Select the field text and copy manually.
        </span>
      )}
      {hint && (
        <span className="muted" style={{ fontSize: "0.8em" }}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function AdminEmptyState({ text }: { text: string }) {
  return (
    <div
      className="muted"
      style={{
        padding: "16px 12px",
        textAlign: "center",
        fontSize: "0.88em",
        border: "1px dashed var(--cf-border)",
        borderRadius: "var(--radius-sm)",
      }}
    >
      {text}
    </div>
  );
}

export function AdminStatCard({
  label,
  value,
  detail,
  tone = "neutral",
}: {
  label: string;
  value: string;
  detail?: string;
  tone?: "neutral" | "success" | "warning" | "danger";
}) {
  const valueColor =
    tone === "success"
      ? "var(--cf-success)"
      : tone === "warning"
        ? "var(--cf-warning)"
        : tone === "danger"
          ? "var(--cf-danger)"
          : "var(--cf-text-primary)";
  return (
    <div
      style={{
        padding: "10px 12px",
        borderRadius: "var(--radius-sm)",
        background: "var(--cf-bg-surface)",
        border: "1px solid var(--cf-border)",
        display: "flex",
        flexDirection: "column",
        gap: "3px",
      }}
    >
      <span className="muted" style={{ fontSize: "0.78em" }}>
        {label}
      </span>
      <span style={{ fontWeight: 700, fontSize: "1.05em", color: valueColor }}>{value}</span>
      {detail && (
        <span className="muted" style={{ fontSize: "0.78em" }}>
          {detail}
        </span>
      )}
    </div>
  );
}

export interface PendingConfirm {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

export const tableRowStyle = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "10px",
  padding: "8px 10px",
  borderRadius: "var(--radius-sm)",
  background: "var(--cf-bg-surface)",
  border: "1px solid var(--cf-border)",
  flexWrap: "wrap" as const,
};

export const inlineListStyle = {
  display: "flex",
  flexDirection: "column" as const,
  gap: "6px",
};

export const actionGroupStyle = {
  display: "flex",
  alignItems: "center",
  gap: "6px",
  flexWrap: "wrap" as const,
};
