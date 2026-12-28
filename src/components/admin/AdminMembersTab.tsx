import { useCallback, useEffect, useState } from "preact/hooks";
import type { CampfirePortableClient, Channel } from "@campfire/sdk/browser";
import {
  canModerateTarget,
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

interface AdminUserRow {
  id: string;
  username: string;
  display_name: string;
  handle: string;
  role: string;
  status: string;
  is_bot?: boolean;
  is_banned: boolean;
  mfa_enabled: boolean;
  created_at: string;
}

interface AdminMembersTabProps {
  client: CampfirePortableClient;
  role: string;
  channels: Channel[];
  currentUserId?: string;
  onConfirm: (cfg: PendingConfirm) => void;
  onToast?: (msg: string) => void;
}

const ROLE_OPTIONS = ["member", "moderator", "admin", "owner"] as const;

export function AdminMembersTab({
  client,
  role,
  channels,
  currentUserId,
  onConfirm,
  onToast,
}: AdminMembersTabProps) {
  const canManageRolesAndSecurity = isOwnerOrAdmin(role);
  const canAssignOwner = isOwnerRole(role);

  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const limit = 25;

  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [modChannelId, setModChannelId] = useState<string>(channels[0]?.id ?? "");
  const [banDraft, setBanDraft] = useState<{ user: AdminUserRow; reason: string } | null>(null);
  const [resetTokenResult, setResetTokenResult] = useState<{
    handle: string;
    token: string;
    expiresAt: string;
  } | null>(null);

  useEffect(() => {
    if (!modChannelId && channels.length > 0) {
      setModChannelId(channels[0].id);
    }
  }, [channels, modChannelId]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await client.listAdminUsers({
        q: query.trim() || undefined,
        role: roleFilter || undefined,
        status: statusFilter || undefined,
        limit,
        offset,
      });
      setUsers(Array.isArray(res.users) ? (res.users as AdminUserRow[]) : []);
      setTotal(Number(res.total ?? 0));
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [client, query, roleFilter, statusFilter, offset]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleSearchSubmit = (e: Event) => {
    e.preventDefault();
    setOffset(0);
    void loadUsers();
  };

  const handleRoleChange = (user: AdminUserRow, nextRole: string) => {
    if (nextRole === user.role) return;
    const isOwnerTransfer = nextRole === "owner" || user.role === "owner";
    const body =
      nextRole === "owner"
        ? `Update @${user.username} from ${formatRoleLabel(user.role)} to Owner. WARNING: Owner grants full control over this server, including demoting other owners and restoring backups.`
        : user.role === "owner"
          ? `Demote @${user.username} from Owner to ${formatRoleLabel(nextRole)}. They will lose full server ownership control.`
          : `Update @${user.username} from ${formatRoleLabel(user.role)} to ${formatRoleLabel(nextRole)}.`;
    onConfirm({
      title: `Change role for ${user.display_name}?`,
      body,
      confirmLabel: nextRole === "owner" ? "Grant Owner role" : "Update role",
      danger: isOwnerTransfer,
      onConfirm: async () => {
        setBusyId(user.id);
        setError(null);
        setNotice(null);
        try {
          await client.setAdminUserRole(user.id, nextRole);
          const msg = `Updated ${user.display_name}'s role to ${formatRoleLabel(nextRole)}.`;
          setNotice(msg);
          onToast?.(msg);
          await loadUsers();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleKick = (user: AdminUserRow) => {
    if (!modChannelId) {
      setError("Select a channel first to kick a member.");
      return;
    }
    const chName = channels.find((c) => c.id === modChannelId)?.name ?? "selected channel";
    onConfirm({
      title: `Kick ${user.display_name} from #${chName}?`,
      body: "They will be disconnected from the channel and room keys will rotate.",
      confirmLabel: "Kick member",
      danger: true,
      onConfirm: async () => {
        setBusyId(user.id);
        setError(null);
        setNotice(null);
        try {
          await client.kickFromChannel(modChannelId, { target_user_id: user.id, ban: false });
          const msg = `Kicked ${user.display_name} from #${chName}.`;
          setNotice(msg);
          onToast?.(msg);
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleMuteToggle = async (user: AdminUserRow, muted: boolean) => {
    if (!modChannelId) {
      setError("Select a channel first to mute a member.");
      return;
    }
    const chName = channels.find((c) => c.id === modChannelId)?.name ?? "selected channel";
    setBusyId(user.id);
    setError(null);
    setNotice(null);
    try {
      await client.muteInChannel(modChannelId, { target_user_id: user.id, muted });
      const msg = muted
        ? `Muted ${user.display_name} in #${chName}.`
        : `Unmuted ${user.display_name} in #${chName}.`;
      setNotice(msg);
      onToast?.(msg);
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmBan = async () => {
    if (!banDraft) return;
    const { user, reason } = banDraft;
    setBusyId(user.id);
    setError(null);
    setNotice(null);
    try {
      await client.banUser(user.id, reason.trim() || null);
      setBanDraft(null);
      const msg = `Banned ${user.display_name} and rotated affected channel keys.`;
      setNotice(msg);
      onToast?.(msg);
      await loadUsers();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleResetMfa = (user: AdminUserRow) => {
    onConfirm({
      title: `Reset Two-Step Sign-In for ${user.display_name}?`,
      body: "This removes their authenticator setup and signs out active sessions.",
      confirmLabel: "Reset Two-Step Sign-In",
      danger: true,
      onConfirm: async () => {
        setBusyId(user.id);
        setError(null);
        setNotice(null);
        try {
          await client.adminResetUserMfa(user.id, { revoke_sessions: true });
          const msg = `Reset Two-Step Sign-In for ${user.display_name}.`;
          setNotice(msg);
          onToast?.(msg);
          await loadUsers();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleIssueResetToken = (user: AdminUserRow) => {
    onConfirm({
      title: `Create password reset link for ${user.display_name}?`,
      body: "Generates a one-time recovery token valid for 24 hours. Share it directly with this user.",
      confirmLabel: "Create link",
      danger: false,
      onConfirm: async () => {
        setBusyId(user.id);
        setError(null);
        setNotice(null);
        try {
          const res = await client.adminIssueResetToken(user.id, { expires_in_hours: 24 });
          setResetTokenResult({
            handle: user.handle || `@${user.username}`,
            token: String(res.reset_token ?? ""),
            expiresAt: String(res.expires_at ?? ""),
          });
          setNotice(`One-time password reset link created for ${user.display_name}. Copy it now — it won't be shown again.`);
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  return (
    <div style={inlineListStyle}>
      {error && <AdminBanner kind="error" message={error} onDismiss={() => setError(null)} />}
      {notice && <AdminBanner kind="success" message={notice} onDismiss={() => setNotice(null)} />}

      {resetTokenResult && (
        <AdminSection
          title={`One-Time Password Reset Link for ${resetTokenResult.handle}`}
          subtitle={`Expires ${formatDateTime(resetTokenResult.expiresAt)}. This token is shown only once.`}
          action={
            <button
              type="button"
              className="btn sm"
              onClick={() => setResetTokenResult(null)}
            >
              Done
            </button>
          }
        >
          <AdminCopyField
            label="Password reset token"
            value={resetTokenResult.token}
            onCopied={onToast}
            hint="Send this securely to the member so they can reset their login password."
          />
        </AdminSection>
      )}

      {banDraft && (
        <AdminSection
          title={`Ban ${banDraft.user.display_name}?`}
          subtitle="Banning revokes their sessions and rotates keys for channels they belonged to."
        >
          <div className="field">
            <label className="field-label" htmlFor="admin-ban-reason">
              Reason (optional)
            </label>
            <input
              id="admin-ban-reason"
              type="text"
              maxLength={500}
              value={banDraft.reason}
              onInput={(e) =>
                setBanDraft({ ...banDraft, reason: (e.target as HTMLInputElement).value })
              }
              placeholder="Explain why this account is being banned"
            />
          </div>
          <div style={actionGroupStyle}>
            <button
              type="button"
              className="btn danger sm"
              disabled={busyId === banDraft.user.id}
              onClick={handleConfirmBan}
            >
              Confirm ban
            </button>
            <button type="button" className="btn sm" onClick={() => setBanDraft(null)}>
              Cancel
            </button>
          </div>
        </AdminSection>
      )}

      <AdminSection
        title="Member Directory"
        subtitle={
          canManageRolesAndSecurity
            ? `${total} account${total === 1 ? "" : "s"} found.`
            : `${total} account${total === 1 ? "" : "s"} found. Role changes, Two-Step Sign-In resets, and password reset links require Owner/Admin access.`
        }
        action={
          <button type="button" className="btn sm" onClick={() => void loadUsers()} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        }
      >
        <form onSubmit={handleSearchSubmit} className="settings-grid">
          <div className="field">
            <label className="field-label" htmlFor="admin-member-search">
              Search
            </label>
            <input
              id="admin-member-search"
              type="search"
              value={query}
              onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
              placeholder="Username or display name"
            />
          </div>
          <div style={{ display: "flex", gap: "8px", alignItems: "flex-end", flexWrap: "wrap" }}>
            <div className="field" style={{ flex: 1, minWidth: "110px" }}>
              <label className="field-label" htmlFor="admin-member-role-filter">
                Role
              </label>
              <select
                id="admin-member-role-filter"
                value={roleFilter}
                onChange={(e) => {
                  setRoleFilter((e.target as HTMLSelectElement).value);
                  setOffset(0);
                }}
              >
                <option value="">All roles</option>
                {ROLE_OPTIONS.map((r) => (
                  <option key={r} value={r}>
                    {formatRoleLabel(r)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field" style={{ flex: 1, minWidth: "110px" }}>
              <label className="field-label" htmlFor="admin-member-status-filter">
                Status
              </label>
              <select
                id="admin-member-status-filter"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter((e.target as HTMLSelectElement).value);
                  setOffset(0);
                }}
              >
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="pending_claim">Pending claim</option>
                <option value="banned">Banned</option>
                <option value="deleted">Deleted</option>
              </select>
            </div>
            <button type="submit" className="btn primary sm">
              Filter
            </button>
          </div>
        </form>

        {channels.length > 0 && (
          <div className="field">
            <label className="field-label" htmlFor="admin-mod-channel">
              Target channel for Kick / Mute actions
            </label>
            <select
              id="admin-mod-channel"
              value={modChannelId}
              onChange={(e) => setModChannelId((e.target as HTMLSelectElement).value)}
            >
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  #{ch.name} ({ch.type})
                </option>
              ))}
            </select>
          </div>
        )}

        {users.length === 0 ? (
          <AdminEmptyState text={loading ? "Loading members…" : "No matching members found."} />
        ) : (
          <div style={inlineListStyle}>
            {users.map((u) => {
              const isSelf = Boolean(currentUserId && u.id === currentUserId);
              const canAct = canModerateTarget(role, u.role);
              const busy = busyId === u.id;
              return (
                <div key={u.id} style={tableRowStyle}>
                  <div style={{ minWidth: "180px", flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      <strong>{u.display_name}</strong>
                      <AdminRoleBadge role={u.role} />
                      {u.is_bot && <span className="trust-pill archived">bot</span>}
                      {u.is_banned && <span className="trust-pill danger">banned</span>}
                      {u.status === "pending_claim" && (
                        <span className="trust-pill warning">pending claim</span>
                      )}
                      {u.mfa_enabled && <span className="trust-pill verified">Two-Step Sign-In</span>}
                    </div>
                    <div className="muted" style={{ fontSize: "0.8em" }}>
                      {u.handle || `@${u.username}`} · Joined {formatDateTime(u.created_at)}
                    </div>
                  </div>

                  <div style={actionGroupStyle}>
                    {canManageRolesAndSecurity && canAct && !isSelf && !u.is_bot && u.status !== "deleted" && (
                      <select
                        aria-label={`Change role for ${u.display_name}`}
                        value={u.role}
                        disabled={busy || (u.role === "owner" && !canAssignOwner)}
                        onChange={(e) =>
                          handleRoleChange(u, (e.target as HTMLSelectElement).value)
                        }
                        style={{
                          padding: "4px 6px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--cf-bg-elevated)",
                          border: "1px solid var(--cf-border)",
                          fontSize: "0.85em",
                        }}
                      >
                        {ROLE_OPTIONS.map((opt) => (
                          <option
                            key={opt}
                            value={opt}
                            disabled={opt === "owner" && !canAssignOwner}
                          >
                            {formatRoleLabel(opt)}
                          </option>
                        ))}
                      </select>
                    )}

                    {canAct && !isSelf && !u.is_banned && u.status !== "deleted" && modChannelId && (() => {
                      const targetCh = channels.find((c) => c.id === modChannelId);
                      const chLabel = targetCh ? `#${targetCh.name}` : "selected channel";
                      return (
                        <>
                          <button
                            type="button"
                            className="btn sm"
                            disabled={busy}
                            title={`Mute ${u.display_name} in ${chLabel}`}
                            onClick={() => void handleMuteToggle(u, true)}
                          >
                            Mute in {chLabel}
                          </button>
                          <button
                            type="button"
                            className="btn sm"
                            disabled={busy}
                            title={`Unmute ${u.display_name} in ${chLabel}`}
                            onClick={() => void handleMuteToggle(u, false)}
                          >
                            Unmute in {chLabel}
                          </button>
                          <button
                            type="button"
                            className="btn sm"
                            disabled={busy}
                            title={`Kick ${u.display_name} from ${chLabel}`}
                            onClick={() => handleKick(u)}
                          >
                            Kick
                          </button>
                        </>
                      );
                    })()}

                    {canManageRolesAndSecurity && canAct && !isSelf && !u.is_bot && u.mfa_enabled && (
                      <button
                        type="button"
                        className="btn sm"
                        disabled={busy}
                        onClick={() => handleResetMfa(u)}
                      >
                        Reset Two-Step Sign-In
                      </button>
                    )}

                    {canManageRolesAndSecurity && canAct && !isSelf && !u.is_bot && u.status === "active" && (
                      <button
                        type="button"
                        className="btn sm"
                        disabled={busy}
                        onClick={() => handleIssueResetToken(u)}
                      >
                        Password Reset Link
                      </button>
                    )}

                    {canAct && !isSelf && !u.is_banned && u.status !== "deleted" && (
                      <button
                        type="button"
                        className="btn danger sm"
                        disabled={busy}
                        onClick={() => setBanDraft({ user: u, reason: "" })}
                      >
                        Ban
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="muted" style={{ fontSize: "0.82em" }}>
            Showing {total === 0 ? 0 : offset + 1}–{Math.min(offset + users.length, total)} of {total}
          </span>
          <div style={actionGroupStyle}>
            <button
              type="button"
              className="btn sm"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - limit))}
            >
              Previous
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={offset + limit >= total || loading}
              onClick={() => setOffset(offset + limit)}
            >
              Next
            </button>
          </div>
        </div>
      </AdminSection>
    </div>
  );
}
