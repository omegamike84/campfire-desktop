import { useCallback, useEffect, useState } from "preact/hooks";
import type { CampfirePortableClient } from "@campfire/sdk/browser";
import {
  formatAdminError,
  formatDateTime,
  formatRoleLabel,
  isOwnerOrAdmin,
  isOwnerRole,
} from "./adminHelpers";
import {
  AdminBanner,
  AdminCopyField,
  AdminEmptyState,
  AdminRoleBadge,
  AdminSection,
  actionGroupStyle,
  inlineListStyle,
  tableRowStyle,
  type PendingConfirm,
} from "./adminShared";

interface InviteRow {
  id: string;
  code_prefix: string;
  grants_role: string;
  expires_at: string | null;
  max_uses: number | null;
  use_count: number;
  revoked: boolean;
  created_at: string;
}

interface AdminInvitesTabProps {
  client: CampfirePortableClient;
  role: string;
  onConfirm: (cfg: PendingConfirm) => void;
  onToast?: (msg: string) => void;
}

const numberInputStyle = {
  width: "100%",
  padding: "7px 10px",
  borderRadius: "var(--radius-sm)",
  background: "var(--cf-bg-surface)",
  border: "1px solid var(--cf-border)",
  color: "var(--cf-text-primary)",
  fontSize: "0.9em",
};

export function AdminInvitesTab({ client, role, onConfirm, onToast }: AdminInvitesTabProps) {
  const canManage = isOwnerOrAdmin(role);
  const isOwner = isOwnerRole(role);

  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create invite form
  const [grantsRole, setGrantsRole] = useState("member");
  const [expiresHours, setExpiresHours] = useState("72");
  const [maxUses, setMaxUses] = useState("1");
  const [createdInviteCode, setCreatedInviteCode] = useState<string | null>(null);

  // Provision account form
  const [provUsername, setProvUsername] = useState("");
  const [provDisplayName, setProvDisplayName] = useState("");
  const [provRole, setProvRole] = useState("member");
  const [provExpiresHours, setProvExpiresHours] = useState("72");
  const [provisionResult, setProvisionResult] = useState<{
    handle: string;
    claimToken: string;
    claimUri: string;
    expiresAt: string;
  } | null>(null);

  const loadInvites = useCallback(async () => {
    if (!canManage) return;
    setLoading(true);
    setError(null);
    try {
      const rows = await client.listInvites();
      setInvites(Array.isArray(rows) ? (rows as InviteRow[]) : []);
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [client, canManage]);

  useEffect(() => {
    void loadInvites();
  }, [loadInvites]);

  if (!canManage) {
    return (
      <AdminBanner
        kind="info"
        message="Invites and pre-provisioned accounts are restricted to Owners and Admins. Ask an Admin to generate invite codes or claim links."
      />
    );
  }

  const handleCreateInvite = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    setCreatedInviteCode(null);
    try {
      const hours = expiresHours.trim() ? Number(expiresHours) : null;
      const uses = maxUses.trim() ? Number(maxUses) : null;
      const res = await client.createInvite({
        grants_role: grantsRole,
        expires_in_hours: hours && Number.isFinite(hours) ? Math.trunc(hours) : null,
        max_uses: uses && Number.isFinite(uses) ? Math.trunc(uses) : null,
      });
      setCreatedInviteCode(String(res.code ?? ""));
      setNotice("Invite code created. Copy it now — the full code is only displayed once.");
      await loadInvites();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = (inv: InviteRow) => {
    onConfirm({
      title: `Revoke invite ${inv.code_prefix}…?`,
      body: "Anyone who hasn't used this invite yet will no longer be able to join with it.",
      confirmLabel: "Revoke invite",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
          await client.revokeInvite(inv.id);
          setNotice(`Revoked invite ${inv.code_prefix}….`);
          await loadInvites();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const handleProvisionUser = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    setProvisionResult(null);
    try {
      const hours = Number(provExpiresHours) || 72;
      const res = await client.provisionUser({
        username: provUsername.trim().toLowerCase(),
        display_name: provDisplayName.trim(),
        role: provRole,
        expires_in_hours: Math.min(720, Math.max(1, Math.trunc(hours))),
      });
      const userObj = (res.user ?? {}) as Record<string, unknown>;
      setProvisionResult({
        handle: String(userObj.handle ?? `@${provUsername.trim().toLowerCase()}`),
        claimToken: String(res.claim_token ?? ""),
        claimUri: String(res.claim_uri ?? ""),
        expiresAt: String(res.expires_at ?? ""),
      });
      setProvUsername("");
      setProvDisplayName("");
      setNotice("Account reserved. Copy the claim link or token below — it won't be shown again.");
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={inlineListStyle}>
      {error && <AdminBanner kind="error" message={error} onDismiss={() => setError(null)} />}
      {notice && <AdminBanner kind="success" message={notice} onDismiss={() => setNotice(null)} />}

      <AdminSection
        title="Create Invite Code"
        subtitle="Share a one-time or multi-use code so new members can sign up."
      >
        <form onSubmit={handleCreateInvite} style={inlineListStyle}>
          <div className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="inv-role">
                Starting role
              </label>
              <select
                id="inv-role"
                value={grantsRole}
                onChange={(e) => setGrantsRole((e.target as HTMLSelectElement).value)}
              >
                <option value="member">{formatRoleLabel("member")}</option>
                <option value="moderator">{formatRoleLabel("moderator")}</option>
                {isOwner && <option value="admin">{formatRoleLabel("admin")}</option>}
                {isOwner && <option value="owner">{formatRoleLabel("owner")}</option>}
              </select>
            </div>
            <div style={{ display: "flex", gap: "8px" }}>
              <div className="field" style={{ flex: 1 }}>
                <label className="field-label" htmlFor="inv-hours">
                  Expires (hours)
                </label>
                <input
                  id="inv-hours"
                  type="number"
                  min={1}
                  max={8760}
                  value={expiresHours}
                  onInput={(e) => setExpiresHours((e.target as HTMLInputElement).value)}
                  placeholder="72 (blank = never)"
                  style={numberInputStyle}
                />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label className="field-label" htmlFor="inv-uses">
                  Max uses
                </label>
                <input
                  id="inv-uses"
                  type="number"
                  min={1}
                  max={10000}
                  value={maxUses}
                  onInput={(e) => setMaxUses((e.target as HTMLInputElement).value)}
                  placeholder="1 (blank = unlimited)"
                  style={numberInputStyle}
                />
              </div>
            </div>
          </div>
          <div style={actionGroupStyle}>
            <button type="submit" className="btn primary sm" disabled={busy}>
              Create invite
            </button>
          </div>
        </form>

        {createdInviteCode && (
          <AdminCopyField
            label="New invite code (shown once)"
            value={createdInviteCode}
            onCopied={onToast}
          />
        )}
      </AdminSection>

      <AdminSection
        title="Existing Invites"
        subtitle="Only code prefixes are stored for security."
        action={
          <button type="button" className="btn sm" onClick={() => void loadInvites()} disabled={loading}>
            Refresh
          </button>
        }
      >
        {invites.length === 0 ? (
          <AdminEmptyState text={loading ? "Loading invites…" : "No invite codes yet."} />
        ) : (
          <div style={inlineListStyle}>
            {invites.map((inv) => (
              <div key={inv.id} style={tableRowStyle}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    <code style={{ fontWeight: 600 }}>{inv.code_prefix}…</code>
                    <AdminRoleBadge role={inv.grants_role} />
                    {inv.revoked && <span className="trust-pill danger">revoked</span>}
                  </div>
                  <div className="muted" style={{ fontSize: "0.8em" }}>
                    Used {inv.use_count}
                    {inv.max_uses !== null ? ` / ${inv.max_uses}` : " (unlimited)"} · Expires{" "}
                    {inv.expires_at ? formatDateTime(inv.expires_at) : "Never"}
                  </div>
                </div>
                {!inv.revoked && (
                  <button
                    type="button"
                    className="btn danger sm"
                    disabled={busy}
                    onClick={() => handleRevoke(inv)}
                  >
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </AdminSection>

      <AdminSection
        title="Admin-Provisioned Accounts"
        subtitle="Reserve an account and hand off a one-time claim link. The member's password and encryption keys are generated on their own device when they claim it — the server never sees them."
      >
        <form onSubmit={handleProvisionUser} style={inlineListStyle}>
          <div className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="prov-username">
                Username
              </label>
              <input
                id="prov-username"
                type="text"
                required
                minLength={2}
                maxLength={64}
                value={provUsername}
                onInput={(e) => setProvUsername((e.target as HTMLInputElement).value)}
                placeholder="alex"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="prov-display">
                Display name
              </label>
              <input
                id="prov-display"
                type="text"
                required
                maxLength={64}
                value={provDisplayName}
                onInput={(e) => setProvDisplayName((e.target as HTMLInputElement).value)}
                placeholder="Alex"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="prov-role">
                Role
              </label>
              <select
                id="prov-role"
                value={provRole}
                onChange={(e) => setProvRole((e.target as HTMLSelectElement).value)}
              >
                <option value="member">{formatRoleLabel("member")}</option>
                <option value="moderator">{formatRoleLabel("moderator")}</option>
                {isOwner && <option value="admin">{formatRoleLabel("admin")}</option>}
                {isOwner && <option value="owner">{formatRoleLabel("owner")}</option>}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="prov-hours">
                Link valid for (hours)
              </label>
              <input
                id="prov-hours"
                type="number"
                min={1}
                max={720}
                value={provExpiresHours}
                onInput={(e) => setProvExpiresHours((e.target as HTMLInputElement).value)}
                style={numberInputStyle}
              />
            </div>
          </div>
          <div style={actionGroupStyle}>
            <button
              type="submit"
              className="btn primary sm"
              disabled={busy || !provUsername.trim() || !provDisplayName.trim()}
            >
              Provision account
            </button>
          </div>
        </form>

        {provisionResult && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              padding: "10px",
              borderRadius: "var(--radius-sm)",
              border: "1px solid var(--cf-accent)",
              background: "var(--accent-soft)",
            }}
          >
            <div style={{ fontSize: "0.86em", fontWeight: 600 }}>
              One-time claim details for {provisionResult.handle} (expires{" "}
              {formatDateTime(provisionResult.expiresAt)})
            </div>
            <AdminCopyField
              label="Claim token"
              value={provisionResult.claimToken}
              onCopied={onToast}
            />
            <AdminCopyField
              label="Claim URI"
              value={provisionResult.claimUri}
              onCopied={onToast}
              hint="Paste this link on the user's device. Their password and post-quantum keys will be created locally."
            />
          </div>
        )}
      </AdminSection>
    </div>
  );
}
