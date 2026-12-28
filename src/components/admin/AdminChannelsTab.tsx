import { useCallback, useEffect, useState } from "preact/hooks";
import type {
  CampfirePortableClient,
  Channel,
  ChannelMemberEntry,
  FederationAccess,
} from "@campfire/sdk/browser";
import { formatAdminError, isOwnerOrAdmin } from "./adminHelpers";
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

const FEDERATION_ACCESS_OPTIONS: ReadonlyArray<{ value: FederationAccess; label: string }> = [
  { value: "local_only", label: "Local members only" },
  { value: "peered_only", label: "Approved peer servers" },
  { value: "open_guests", label: "Open to guest visitors" },
];

interface AdminChannelsTabProps {
  client: CampfirePortableClient;
  role: string;
  channels: Channel[];
  onConfirm: (cfg: PendingConfirm) => void;
  onChannelsChanged?: () => void;
  onOpenArchiveImport?: (channelId?: string) => void;
  onToast?: (msg: string) => void;
}

interface DirectoryUserOption {
  id: string;
  username: string;
  display_name: string;
  is_bot?: boolean;
  is_banned?: boolean;
  status?: string;
}

function clampMaxOccupants(raw: string): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return 16;
  return Math.min(16, Math.max(2, n));
}

export function AdminChannelsTab({
  client,
  role,
  channels: initialChannels,
  onConfirm,
  onChannelsChanged,
  onOpenArchiveImport,
  onToast,
}: AdminChannelsTabProps) {
  const canManage = isOwnerOrAdmin(role);

  const [channels, setChannels] = useState<Channel[]>(initialChannels);
  const [selectedId, setSelectedId] = useState<string>(initialChannels[0]?.id ?? "");
  const [members, setMembers] = useState<ChannelMemberEntry[]>([]);
  const [directoryUsers, setDirectoryUsers] = useState<DirectoryUserOption[]>([]);
  const [treekemMode, setTreekemMode] = useState<string | null>(null);
  const [treekemBusy, setTreekemBusy] = useState(false);

  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create form
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<"text" | "video" | "campfire">("text");
  const [newPrivate, setNewPrivate] = useState(false);
  const [newListed, setNewListed] = useState(false);
  const [newMaxOccupants, setNewMaxOccupants] = useState("16");
  const [newFedAccess, setNewFedAccess] = useState<FederationAccess>("local_only");

  // Edit form for selected channel
  const [editName, setEditName] = useState("");
  const [editPrivate, setEditPrivate] = useState(false);
  const [editArchived, setEditArchived] = useState(false);
  const [editListed, setEditListed] = useState(false);
  const [editMaxOccupants, setEditMaxOccupants] = useState("16");
  const [editFedAccess, setEditFedAccess] = useState<FederationAccess>("local_only");
  const [addMemberUserId, setAddMemberUserId] = useState("");

  const selected = channels.find((c) => c.id === selectedId) ?? null;

  const refreshChannels = useCallback(async (notifyParent = false) => {
    setLoading(true);
    try {
      const list = await client.listChannels();
      setChannels(list);
      if (list.length > 0 && !list.some((c) => c.id === selectedId)) {
        setSelectedId(list[0].id);
      }
      if (notifyParent) {
        onChannelsChanged?.();
      }
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [client, selectedId, onChannelsChanged]);

  useEffect(() => {
    void refreshChannels(false);
  }, []);

  useEffect(() => {
    if (!canManage) return;
    let cancelled = false;
    client
      .listAdminUsers({ limit: 100, offset: 0 })
      .then((res) => {
        if (cancelled) return;
        const rows = Array.isArray(res.users) ? (res.users as DirectoryUserOption[]) : [];
        setDirectoryUsers(rows.filter((u) => !u.is_banned && u.status !== "deleted"));
      })
      .catch(() => {
        if (!cancelled) setDirectoryUsers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [client, canManage]);

  useEffect(() => {
    if (!selected) return;
    setEditName(selected.name);
    setEditPrivate(Boolean(selected.is_private));
    setEditArchived(Boolean(selected.is_archived));
    setEditListed(Boolean(selected.is_listed));
    setEditMaxOccupants(String(clampMaxOccupants(String(selected.max_occupants ?? 16))));
    const maybeFed = (selected as Channel & { federation_access?: FederationAccess }).federation_access;
    setEditFedAccess(maybeFed ?? "local_only");

    let cancelled = false;
    setTreekemBusy(true);
    Promise.all([
      client.listChannelMembers(selected.id).catch(() => []),
      client.getChannelTreekemState(selected.id).catch(() => null),
    ])
      .then(([memRes, tkRes]) => {
        if (cancelled) return;
        const rows = Array.isArray(memRes) ? memRes : memRes.items ?? [];
        setMembers(rows);
        setTreekemMode(
          tkRes && typeof tkRes.key_distribution_mode === "string"
            ? tkRes.key_distribution_mode
            : "pairwise",
        );
      })
      .finally(() => {
        if (!cancelled) setTreekemBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, selected?.id]);

  const handleCreate = async (e: Event) => {
    e.preventDefault();
    if (!newName.trim()) return;
    if (newListed && (newPrivate || newFedAccess === "local_only")) {
      setError(
        "A publicly listed channel must be public (not private) and allow federation (Approved peer servers or Open to guest visitors).",
      );
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await client.createChannel({
        name: newName.trim(),
        type: newType,
        is_private: newPrivate,
        is_listed: newListed,
        max_occupants: clampMaxOccupants(newMaxOccupants),
        federation_access: newFedAccess,
      });
      setNewName("");
      setSelectedId(created.id);
      const msg = `Created channel #${created.name}.`;
      setNotice(msg);
      onToast?.(msg);
      await refreshChannels(true);
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSelected = async (e: Event) => {
    e.preventDefault();
    if (!selected) return;
    if (editListed && (editPrivate || editFedAccess === "local_only")) {
      setError(
        "A publicly listed channel must be public (not private) and allow federation (Approved peer servers or Open to guest visitors).",
      );
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await client.updateChannel(selected.id, {
        name: editName.trim() || selected.name,
        is_private: editPrivate,
        is_archived: editArchived,
        is_listed: editListed,
        max_occupants: clampMaxOccupants(editMaxOccupants),
      });
      await client.setChannelFederationAccess(selected.id, editFedAccess);
      const msg = `Saved settings for #${editName.trim() || selected.name}.`;
      setNotice(msg);
      onToast?.(msg);
      await refreshChannels(true);
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSelected = () => {
    if (!selected) return;
    onConfirm({
      title: `Delete #${selected.name}?`,
      body: "This permanently removes the channel, its messages, and its encryption keys.",
      confirmLabel: "Delete channel",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
          await client.deleteChannel(selected.id);
          const msg = `Deleted #${selected.name}.`;
          setNotice(msg);
          onToast?.(msg);
          setSelectedId("");
          await refreshChannels(true);
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const handleAddMember = async (e: Event) => {
    e.preventDefault();
    if (!selected || !addMemberUserId.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const added = await client.addChannelMember(selected.id, addMemberUserId.trim());
      setMembers((prev) => [...prev.filter((m) => m.user_id !== added.user_id), added]);
      setAddMemberUserId("");
      setNotice(`Added ${added.display_name || added.username} to #${selected.name}.`);
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveMember = (m: ChannelMemberEntry) => {
    if (!selected) return;
    onConfirm({
      title: `Remove ${m.display_name || m.username} from #${selected.name}?`,
      body: "They will lose access to this channel. Rotate keys afterward if this channel is private.",
      confirmLabel: "Remove member",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
          await client.removeChannelMember(selected.id, m.user_id);
          setMembers((prev) => prev.filter((item) => item.user_id !== m.user_id));
          setNotice(`Removed ${m.display_name || m.username} from #${selected.name}.`);
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const isTreekemActive = treekemMode === "treekem_v2";
  const memberIds = new Set(members.map((m) => m.user_id));
  const addableUsers = directoryUsers.filter((u) => !memberIds.has(u.id));

  return (
    <div style={inlineListStyle}>
      {error && <AdminBanner kind="error" message={error} onDismiss={() => setError(null)} />}
      {notice && <AdminBanner kind="success" message={notice} onDismiss={() => setNotice(null)} />}

      <AdminSection
        title="Channel List & Archive Import"
        subtitle={
          canManage
            ? "Select a channel to edit settings, encryption scaling, and members."
            : "Moderators can inspect channel members and launch archive imports."
        }
        action={
          <div style={actionGroupStyle}>
            {onOpenArchiveImport && (
              <button
                type="button"
                className="btn sm"
                onClick={() => onOpenArchiveImport(selected?.id)}
              >
                Import Discord / Matrix Archive
              </button>
            )}
            <button type="button" className="btn sm" onClick={() => void refreshChannels(false)} disabled={loading}>
              Refresh
            </button>
          </div>
        }
      >
        {channels.length === 0 ? (
          <AdminEmptyState text={loading ? "Loading channels…" : "No channels found."} />
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            {channels.map((ch) => (
              <button
                key={ch.id}
                type="button"
                className={`btn sm ${ch.id === selectedId ? "primary" : ""}`}
                onClick={() => setSelectedId(ch.id)}
              >
                #{ch.name} {ch.is_private ? "(private)" : ""}
              </button>
            ))}
          </div>
        )}
      </AdminSection>

      {selected && (
        <AdminSection
          title={`Settings for #${selected.name}`}
          subtitle={`Type: ${selected.type} · Key epoch ${selected.current_key_epoch}`}
          action={
            canManage ? (
              <button type="button" className="btn danger sm" disabled={busy} onClick={handleDeleteSelected}>
                Delete channel
              </button>
            ) : undefined
          }
        >
          <form onSubmit={handleSaveSelected} style={inlineListStyle}>
            <div className="settings-grid">
              <div className="field">
                <label className="field-label" htmlFor="ch-edit-name">
                  Channel name
                </label>
                <input
                  id="ch-edit-name"
                  type="text"
                  disabled={!canManage}
                  value={editName}
                  onInput={(e) => setEditName((e.target as HTMLInputElement).value)}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="ch-edit-max">
                  Max room occupants
                </label>
                <input
                  id="ch-edit-max"
                  type="number"
                  min={2}
                  max={16}
                  disabled={!canManage}
                  value={editMaxOccupants}
                  onInput={(e) => setEditMaxOccupants((e.target as HTMLInputElement).value)}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="ch-edit-fed">
                  Federation access
                </label>
                <select
                  id="ch-edit-fed"
                  disabled={!canManage}
                  value={editFedAccess}
                  onChange={(e) => setEditFedAccess((e.target as HTMLSelectElement).value as FederationAccess)}
                >
                  {FEDERATION_ACCESS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <span className="field-label">Key distribution mode</span>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "7px 10px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--cf-bg-surface)",
                    border: "1px solid var(--cf-border)",
                    fontSize: "0.86em",
                  }}
                >
                  <span className={`trust-pill ${isTreekemActive ? "verified" : "archived"}`}>
                    {treekemBusy
                      ? "Checking…"
                      : isTreekemActive
                        ? "High-Scale PQ-TreeKEM"
                        : "Standard Pairwise"}
                  </span>
                </div>
                <span className="muted" style={{ fontSize: "0.78em" }}>
                  Standard Pairwise works best for small groups. High-Scale PQ-TreeKEM reduces key-rotation overhead in large channels once enabled on the server.
                </span>
              </div>
            </div>

            <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "0.88em" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  type="checkbox"
                  disabled={!canManage}
                  checked={editPrivate}
                  onChange={(e) => setEditPrivate((e.target as HTMLInputElement).checked)}
                />
                Private channel
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  type="checkbox"
                  disabled={!canManage || editPrivate || editFedAccess === "local_only"}
                  checked={editListed && !editPrivate && editFedAccess !== "local_only"}
                  onChange={(e) => setEditListed((e.target as HTMLInputElement).checked)}
                />
                List publicly in server card
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  type="checkbox"
                  disabled={!canManage}
                  checked={editArchived}
                  onChange={(e) => setEditArchived((e.target as HTMLInputElement).checked)}
                />
                Archived (read-only)
              </label>
            </div>

            {canManage && (
              <div style={actionGroupStyle}>
                <button type="submit" className="btn primary sm" disabled={busy}>
                  Save channel changes
                </button>
              </div>
            )}
          </form>
        </AdminSection>
      )}

      {selected && (
        <AdminSection
          title={`Members in #${selected.name}`}
          subtitle={`${members.length} explicit member${members.length === 1 ? "" : "s"}.`}
        >
          {canManage && (
            <form onSubmit={handleAddMember} style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              {addableUsers.length > 0 ? (
                <select
                  aria-label="Select member to add to channel"
                  value={addMemberUserId}
                  onChange={(e) => setAddMemberUserId((e.target as HTMLSelectElement).value)}
                  style={{
                    flex: 1,
                    minWidth: "220px",
                    padding: "6px 10px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--cf-bg-surface)",
                    border: "1px solid var(--cf-border)",
                  }}
                >
                  <option value="">Choose a member to add…</option>
                  {addableUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.display_name || u.username} (@{u.username}){u.is_bot ? " [bot]" : ""}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  aria-label="User ID to add to channel"
                  placeholder="Paste user UUID to add"
                  value={addMemberUserId}
                  onInput={(e) => setAddMemberUserId((e.target as HTMLInputElement).value)}
                  style={{
                    flex: 1,
                    minWidth: "220px",
                    padding: "6px 10px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--cf-bg-surface)",
                    border: "1px solid var(--cf-border)",
                  }}
                />
              )}
              <button type="submit" className="btn primary sm" disabled={busy || !addMemberUserId.trim()}>
                Add member
              </button>
            </form>
          )}
          {members.length === 0 ? (
            <AdminEmptyState text="No explicit member entries for this channel." />
          ) : (
            <div style={inlineListStyle}>
              {members.map((m) => (
                <div key={m.user_id} style={tableRowStyle}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    <strong>{m.display_name || m.username}</strong>
                    <span className="muted" style={{ fontSize: "0.8em" }}>
                      @{m.username}
                    </span>
                    <AdminRoleBadge role={m.role} />
                    {m.is_bot && <span className="trust-pill archived">bot</span>}
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      className="btn danger sm"
                      disabled={busy}
                      onClick={() => handleRemoveMember(m)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </AdminSection>
      )}

      {canManage && (
        <AdminSection title="Create New Channel">
          <form onSubmit={handleCreate} style={inlineListStyle}>
            <div className="settings-grid">
              <div className="field">
                <label className="field-label" htmlFor="ch-new-name">
                  Name
                </label>
                <input
                  id="ch-new-name"
                  type="text"
                  required
                  value={newName}
                  onInput={(e) => setNewName((e.target as HTMLInputElement).value)}
                  placeholder="weekend-games"
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="ch-new-type">
                  Type
                </label>
                <select
                  id="ch-new-type"
                  value={newType}
                  onChange={(e) =>
                    setNewType((e.target as HTMLSelectElement).value as "text" | "video" | "campfire")
                  }
                >
                  <option value="text">Text chat</option>
                  <option value="video">Voice & video</option>
                  <option value="campfire">Campfire hangout room</option>
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="ch-new-fed">
                  Federation access
                </label>
                <select
                  id="ch-new-fed"
                  value={newFedAccess}
                  onChange={(e) => setNewFedAccess((e.target as HTMLSelectElement).value as FederationAccess)}
                >
                  {FEDERATION_ACCESS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="ch-new-max">
                  Max occupants
                </label>
                <input
                  id="ch-new-max"
                  type="number"
                  min={2}
                  max={16}
                  value={newMaxOccupants}
                  onInput={(e) => setNewMaxOccupants((e.target as HTMLInputElement).value)}
                />
              </div>
            </div>
            <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "0.88em" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  type="checkbox"
                  checked={newPrivate}
                  onChange={(e) => setNewPrivate((e.target as HTMLInputElement).checked)}
                />
                Private channel
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  type="checkbox"
                  disabled={newPrivate || newFedAccess === "local_only"}
                  checked={newListed && !newPrivate && newFedAccess !== "local_only"}
                  onChange={(e) => setNewListed((e.target as HTMLInputElement).checked)}
                />
                List publicly (requires federated access)
              </label>
            </div>
            <div style={actionGroupStyle}>
              <button type="submit" className="btn primary sm" disabled={busy || !newName.trim()}>
                Create channel
              </button>
            </div>
          </form>
        </AdminSection>
      )}
    </div>
  );
}
