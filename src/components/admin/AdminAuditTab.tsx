import { useCallback, useEffect, useState } from "preact/hooks";
import type { CampfirePortableClient, Channel } from "@campfire/sdk/browser";
import { formatAdminError, formatDateTime } from "./adminHelpers";
import {
  AdminBanner,
  AdminEmptyState,
  AdminRoleBadge,
  AdminSection,
  actionGroupStyle,
  inlineListStyle,
  tableRowStyle,
  type PendingConfirm,
} from "./adminShared";

interface BannedUserRow {
  id: string;
  username: string;
  display_name: string;
  handle: string;
  role: string;
  created_at: string;
}

interface AuditLogRow {
  id: string;
  action: string;
  actor_id: string | null;
  target_user_id: string | null;
  channel_id: string | null;
  notes: string | null;
  notes_opaque: boolean;
  created_at: string;
}

interface AdminAuditTabProps {
  client: CampfirePortableClient;
  channels?: Channel[];
  onConfirm: (cfg: PendingConfirm) => void;
  onToast?: (msg: string) => void;
}

export function AdminAuditTab({ client, channels = [], onConfirm, onToast }: AdminAuditTabProps) {
  const limit = 25;

  const [bans, setBans] = useState<BannedUserRow[]>([]);
  const [bansTotal, setBansTotal] = useState(0);
  const [bansOffset, setBansOffset] = useState(0);
  const [bansLoading, setBansLoading] = useState(false);

  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsOffset, setLogsOffset] = useState(0);
  const [logsLoading, setLogsLoading] = useState(false);
  const [actionFilter, setActionFilter] = useState("");
  const [targetFilter, setTargetFilter] = useState("");

  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadBans = useCallback(async () => {
    setBansLoading(true);
    try {
      const res = await client.listAdminBans({ limit, offset: bansOffset });
      setBans(Array.isArray(res.users) ? (res.users as BannedUserRow[]) : []);
      setBansTotal(Number(res.total ?? 0));
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBansLoading(false);
    }
  }, [client, bansOffset]);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const res = await client.listAuditLogs({
        action: actionFilter.trim() || undefined,
        targetUserId: targetFilter.trim() || undefined,
        limit,
        offset: logsOffset,
      });
      setLogs(Array.isArray(res.logs) ? (res.logs as AuditLogRow[]) : []);
      setLogsTotal(Number(res.total ?? 0));
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setLogsLoading(false);
    }
  }, [client, actionFilter, targetFilter, logsOffset]);

  useEffect(() => {
    void loadBans();
  }, [loadBans]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleUnban = (user: BannedUserRow) => {
    onConfirm({
      title: `Unban ${user.display_name}?`,
      body: `${user.handle || `@${user.username}`} will be allowed to sign in again.`,
      confirmLabel: "Unban user",
      danger: false,
      onConfirm: async () => {
        setBusyId(user.id);
        setError(null);
        setNotice(null);
        try {
          await client.unbanUser(user.id);
          const msg = `Unbanned ${user.display_name}.`;
          setNotice(msg);
          onToast?.(msg);
          await Promise.all([loadBans(), loadLogs()]);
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

      <AdminSection
        title="Active Bans"
        subtitle={`${bansTotal} banned account${bansTotal === 1 ? "" : "s"}.`}
        action={
          <button type="button" className="btn sm" onClick={() => void loadBans()} disabled={bansLoading}>
            Refresh
          </button>
        }
      >
        {bans.length === 0 ? (
          <AdminEmptyState text={bansLoading ? "Loading bans…" : "No accounts are currently banned."} />
        ) : (
          <div style={inlineListStyle}>
            {bans.map((u) => (
              <div key={u.id} style={tableRowStyle}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <strong>{u.display_name}</strong>
                    <AdminRoleBadge role={u.role} />
                  </div>
                  <div className="muted" style={{ fontSize: "0.8em" }}>
                    {u.handle || `@${u.username}`} · ID {u.id}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busyId === u.id}
                  onClick={() => handleUnban(u)}
                >
                  Unban
                </button>
              </div>
            ))}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="muted" style={{ fontSize: "0.82em" }}>
            {bansTotal === 0 ? "0" : `${bansOffset + 1}–${Math.min(bansOffset + bans.length, bansTotal)}`} of {bansTotal}
          </span>
          <div style={actionGroupStyle}>
            <button
              type="button"
              className="btn sm"
              disabled={bansOffset === 0 || bansLoading}
              onClick={() => setBansOffset(Math.max(0, bansOffset - limit))}
            >
              Previous
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={bansOffset + limit >= bansTotal || bansLoading}
              onClick={() => setBansOffset(bansOffset + limit)}
            >
              Next
            </button>
          </div>
        </div>
      </AdminSection>

      <AdminSection
        title="Audit Log"
        subtitle={`${logsTotal} recorded event${logsTotal === 1 ? "" : "s"}.`}
        action={
          <button type="button" className="btn sm" onClick={() => void loadLogs()} disabled={logsLoading}>
            Refresh
          </button>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setLogsOffset(0);
            void loadLogs();
          }}
          className="settings-grid"
        >
          <div className="field">
            <label className="field-label" htmlFor="admin-audit-action">
              Action name
            </label>
            <input
              id="admin-audit-action"
              type="text"
              value={actionFilter}
              onInput={(e) => setActionFilter((e.target as HTMLInputElement).value)}
              placeholder="e.g. user_banned, role_updated"
            />
          </div>
          <div style={{ display: "flex", gap: "8px", alignItems: "flex-end" }}>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="admin-audit-target">
                Target user ID
              </label>
              <input
                id="admin-audit-target"
                type="text"
                value={targetFilter}
                onInput={(e) => setTargetFilter((e.target as HTMLInputElement).value)}
                placeholder="UUID (optional)"
              />
            </div>
            <button type="submit" className="btn primary sm">
              Apply
            </button>
          </div>
        </form>

        {logs.length === 0 ? (
          <AdminEmptyState text={logsLoading ? "Loading audit logs…" : "No audit log entries match this filter."} />
        ) : (
          <div style={inlineListStyle}>
            {logs.map((entry) => (
              <div key={entry.id} style={tableRowStyle}>
                <div style={{ flex: 1, minWidth: "220px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "0.86em",
                        fontWeight: 600,
                      }}
                    >
                      {entry.action}
                    </span>
                    <span className="muted" style={{ fontSize: "0.78em" }}>
                      {formatDateTime(entry.created_at)}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: "0.79em" }}>
                    {entry.actor_id ? `Actor: ${entry.actor_id}` : "Actor: system"}
                    {entry.target_user_id ? ` · Target: ${entry.target_user_id}` : ""}
                    {entry.channel_id
                      ? ` · Channel: ${
                          channels.find((c) => c.id === entry.channel_id)?.name
                            ? `#${channels.find((c) => c.id === entry.channel_id)!.name}`
                            : entry.channel_id
                        }`
                      : ""}
                  </div>
                  {entry.notes && (
                    <div
                      style={{
                        fontSize: "0.82em",
                        marginTop: "3px",
                        fontFamily: "var(--font-mono)",
                        wordBreak: "break-word",
                      }}
                    >
                      {entry.notes_opaque ? "Encrypted note" : entry.notes}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="muted" style={{ fontSize: "0.82em" }}>
            {logsTotal === 0 ? "0" : `${logsOffset + 1}–${Math.min(logsOffset + logs.length, logsTotal)}`} of {logsTotal}
          </span>
          <div style={actionGroupStyle}>
            <button
              type="button"
              className="btn sm"
              disabled={logsOffset === 0 || logsLoading}
              onClick={() => setLogsOffset(Math.max(0, logsOffset - limit))}
            >
              Previous
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={logsOffset + limit >= logsTotal || logsLoading}
              onClick={() => setLogsOffset(logsOffset + limit)}
            >
              Next
            </button>
          </div>
        </div>
      </AdminSection>
    </div>
  );
}
