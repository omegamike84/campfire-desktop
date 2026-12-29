import { useCallback, useEffect, useState } from "preact/hooks";
import { b64Encode, hexEncode, type CampfirePortableClient } from "@campfire/sdk/browser";
import {
  formatAdminError,
  isOwnerRole,
  parseRepitchJsonSafe,
  parseSafeJsonObject,
  validateQuorumConfig,
  type QuorumStewardDraft,
} from "./adminHelpers";
import {
  AdminBanner,
  AdminEmptyState,
  AdminSection,
  actionGroupStyle,
  inlineListStyle,
  tableRowStyle,
  type PendingConfirm,
} from "./adminShared";

interface CommunityRootState {
  community_id: string | null;
  quorum_threshold: number | null;
  quorum_seq: number;
  stewards: Array<{ label?: string; steward_sig_fp: string; steward_sig_pub: string }>;
  latest_migration_cert: Record<string, any> | null;
}

interface AdminQuorumTabProps {
  client: CampfirePortableClient;
  role: string;
  onConfirm: (cfg: PendingConfirm) => void;
  onToast?: (msg: string) => void;
}

type LocalStewardDraft = QuorumStewardDraft & { localId: string };

const makeLocalSteward = (draft?: Partial<QuorumStewardDraft>): LocalStewardDraft => ({
  localId: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `st-${Math.random().toString(36).slice(2)}`,
  label: draft?.label ?? "",
  steward_sig_fp: draft?.steward_sig_fp ?? "",
  steward_sig_pub: draft?.steward_sig_pub ?? "",
});

export function AdminQuorumTab({ client, role, onConfirm, onToast }: AdminQuorumTabProps) {
  const isOwner = isOwnerRole(role);
  const [root, setRoot] = useState<CommunityRootState | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  // Steward quorum form
  const [threshold, setThreshold] = useState("1");
  const [stewards, setStewards] = useState<LocalStewardDraft[]>([makeLocalSteward()]);
  const [staffUsers, setStaffUsers] = useState<Array<{ id: string; username: string; display_name: string; role: string }>>([]);
  const [selectedStaffId, setSelectedStaffId] = useState("");
  const [pendingStaffDevices, setPendingStaffDevices] = useState<
    Array<{ device_id: string; fingerprint_sha384: string; ik_sig_pub: string; label: string }>
  >([]);

  // Domain migration certificate JSON
  const [certJson, setCertJson] = useState("");

  // Repitch snapshot file
  const [repitchFileName, setRepitchFileName] = useState<string | null>(null);
  const [repitchBundle, setRepitchBundle] = useState<Record<string, any> | null>(null);

  const loadRoot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = (await client.getCommunityRoot()) as CommunityRootState;
      setRoot(res);
      if (res.quorum_threshold) setThreshold(String(res.quorum_threshold));
      if (Array.isArray(res.stewards) && res.stewards.length > 0) {
        setStewards(
          res.stewards.map((s) =>
            makeLocalSteward({
              label: s.label ?? "",
              steward_sig_fp: s.steward_sig_fp ?? "",
              steward_sig_pub: s.steward_sig_pub ?? "",
            }),
          ),
        );
      }
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadRoot();
    void client
      .listUsers({ paginated: false })
      .then((list) => {
        if (!Array.isArray(list)) return;
        const staff = list
          .filter((u: any) => u && (u.role === "owner" || u.role === "admin"))
          .map((u: any) => ({
            id: String(u.id),
            username: String(u.username ?? ""),
            display_name: String(u.display_name ?? u.username ?? ""),
            role: String(u.role ?? "admin"),
          }));
        setStaffUsers(staff);
      })
      .catch(() => {});
  }, [client, loadRoot]);

  const appendUniqueSteward = (draft: QuorumStewardDraft) => {
    const fp = draft.steward_sig_fp.trim().toLowerCase();
    setError(null);
    setInfoNotice(null);
    if (stewards.some((s) => s.steward_sig_fp.trim().toLowerCase() === fp)) {
      setInfoNotice("That device is already in the steward list.");
      return;
    }
    const cleaned = stewards.filter(
      (s) => s.steward_sig_fp.trim() || s.steward_sig_pub.trim() || s.label.trim(),
    );
    if (cleaned.length >= 16) {
      setError("A community can have at most 16 stewards.");
      return;
    }
    setStewards([...cleaned, makeLocalSteward(draft)]);
  };

  const handleAddCurrentDevice = async () => {
    if (!client.sigKeypair) {
      setError("Current device signing key is unavailable.");
      return;
    }
    setError(null);
    const fp = hexEncode(await client.crypto.sigFingerprintSha384(client.sigKeypair.publicKey));
    appendUniqueSteward({
      label: `This device (${client.deviceId.slice(0, 8)})`,
      steward_sig_fp: fp,
      steward_sig_pub: b64Encode(client.sigKeypair.publicKey),
    });
  };

  const handleAddStaffMember = async () => {
    if (!selectedStaffId) return;
    setError(null);
    setInfoNotice(null);
    setPendingStaffDevices([]);
    setBusy(true);
    try {
      const keys = await client.getUserKeys(selectedStaffId);
      const activeList = Array.isArray(keys)
        ? keys.filter((k: any) => !k.revoked_at && typeof k.ik_sig_pub === "string" && k.fingerprint_sha384)
        : [];
      if (activeList.length === 0) {
        setError("Selected admin has no active signing key registered.");
        return;
      }
      const staff = staffUsers.find((u) => u.id === selectedStaffId);
      const baseLabel = staff ? `${staff.display_name} (@${staff.username})` : `Admin ${selectedStaffId.slice(0, 8)}`;
      if (activeList.length === 1) {
        const active = activeList[0];
        appendUniqueSteward({
          label: baseLabel,
          steward_sig_fp: String(active.fingerprint_sha384).trim().toLowerCase(),
          steward_sig_pub: active.ik_sig_pub,
        });
        setSelectedStaffId("");
      } else {
        setPendingStaffDevices(
          activeList.map((k: any) => ({
            device_id: String(k.device_id ?? ""),
            fingerprint_sha384: String(k.fingerprint_sha384).trim().toLowerCase(),
            ik_sig_pub: String(k.ik_sig_pub),
            label: baseLabel,
          })),
        );
      }
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const updateSteward = (index: number, patch: Partial<QuorumStewardDraft>) => {
    setStewards((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const handleSaveQuorum = async (e: Event) => {
    e.preventDefault();
    const numThreshold = Number(threshold);
    const check = validateQuorumConfig(numThreshold, stewards);
    if (!check.ok) {
      setError(check.error ?? "Invalid steward configuration.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await client.updateCommunityQuorum({
        threshold: numThreshold,
        stewards: stewards.map((s) => ({
          label: s.label.trim(),
          steward_sig_fp: s.steward_sig_fp.trim().toLowerCase(),
          steward_sig_pub: s.steward_sig_pub.trim(),
        })),
      });
      const msg = "Steward quorum updated.";
      setNotice(msg);
      onToast?.(msg);
      await loadRoot();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAnnounceCert = async (e: Event) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const check = parseSafeJsonObject(certJson, 512 * 1024, "Migration certificate");
    if (!check.ok || !check.value) {
      setError(check.error ?? "Migration certificate is not valid JSON.");
      return;
    }
    const parsed = check.value;
    setBusy(true);
    try {
      await client.publishMigrationCert(parsed);
      setCertJson("");
      const msg = "Domain migration certificate announced.";
      setNotice(msg);
      onToast?.(msg);
      await loadRoot();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRepitchFile = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    setRepitchBundle(null);
    setRepitchFileName(null);
    setError(null);
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      setError("Snapshot file exceeds the 25 MiB safety limit.");
      return;
    }
    try {
      const text = await file.text();
      const res = parseRepitchJsonSafe(text);
      if (!res.ok || !res.bundle) {
        setError(res.error ?? "Invalid snapshot file.");
        return;
      }
      setRepitchBundle(res.bundle);
      setRepitchFileName(file.name);
      setNotice(
        `Loaded snapshot "${file.name}" (${Array.isArray(res.bundle.entries) ? res.bundle.entries.length : 0} entries). Review and confirm to restore.`,
      );
    } catch {
      setError("Could not read the selected snapshot file.");
    }
  };

  const handleConfirmRepitch = () => {
    if (!repitchBundle) return;
    const entryCount = Array.isArray(repitchBundle.entries) ? repitchBundle.entries.length : 0;
    onConfirm({
      title: "Restore community from backup?",
      body: `This will replay ${entryCount} signed snapshot entries onto this server. Restoring onto a non-empty server may overwrite or conflict with existing channels, settings, and messages. Only proceed on a clean or intended recovery target.`,
      confirmLabel: "Restore community",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
          const res = await client.repitchCommunity(repitchBundle);
          const msg = `Restore complete: ${res.entries_restored ?? 0} entries, ${res.channels_restored ?? 0} channels, ${res.messages_restored ?? 0} messages.`;
          setNotice(msg);
          onToast?.(msg);
          setRepitchBundle(null);
          setRepitchFileName(null);
          await loadRoot();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  return (
    <div style={inlineListStyle}>
      {error && <AdminBanner kind="error" message={error} onDismiss={() => setError(null)} />}
      {notice && <AdminBanner kind="success" message={notice} onDismiss={() => setNotice(null)} />}
      {infoNotice && (
        <div className="alert" role="status" style={{ fontSize: "0.85em" }}>
          {infoNotice}
        </div>
      )}
      {pendingStaffDevices.length > 1 && (
        <div className="alert" role="region" aria-label="Choose steward device key" style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          <div style={{ fontSize: "0.85em", fontWeight: 600 }}>
            Multiple active devices found — choose which device key to add:
          </div>
          {pendingStaffDevices.map((dev) => (
            <div key={dev.device_id || dev.fingerprint_sha384} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <span className="mono" style={{ fontSize: "0.78em" }}>
                {dev.device_id.slice(0, 8)} · {dev.fingerprint_sha384.slice(0, 16)}…
              </span>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  appendUniqueSteward({
                    label: `${dev.label} (${dev.device_id.slice(0, 8)})`,
                    steward_sig_fp: dev.fingerprint_sha384,
                    steward_sig_pub: dev.ik_sig_pub,
                  });
                  setPendingStaffDevices([]);
                  setSelectedStaffId("");
                }}
              >
                Use this device
              </button>
            </div>
          ))}
          <button type="button" className="btn ghost sm" onClick={() => setPendingStaffDevices([])}>
            Cancel
          </button>
        </div>
      )}

      <AdminSection
        title="Community Continuity Status"
        subtitle="Track your community ID and steward approval rules used for moving to a new domain."
        action={
          <button type="button" className="btn sm" onClick={() => void loadRoot()} disabled={loading}>
            Refresh
          </button>
        }
      >
        {!root ? (
          <AdminEmptyState text={loading ? "Loading community root…" : "No community root loaded."} />
        ) : (
          <div style={inlineListStyle}>
            <div style={tableRowStyle}>
              <div>
                <div className="muted" style={{ fontSize: "0.79em" }}>Community ID</div>
                <code style={{ fontSize: "0.86em" }}>{root.community_id ?? "Not initialized"}</code>
              </div>
              <div>
                <span className="trust-pill verified">
                  Quorum: {root.quorum_threshold ?? "—"} of {root.stewards?.length ?? 0}
                </span>{" "}
                <span className="trust-pill archived">Seq #{root.quorum_seq ?? 0}</span>
              </div>
            </div>
            {root.latest_migration_cert && (
              <div className="muted" style={{ fontSize: "0.82em" }}>
                Latest move certificate:{" "}
                <code>{String(root.latest_migration_cert.old_domain ?? "?")}</code> →{" "}
                <code>{String(root.latest_migration_cert.new_domain ?? "?")}</code>
              </div>
            )}
            <div className="muted" style={{ fontSize: "0.8em" }}>
              <strong>Quorum</strong> is the minimum number of trusted stewards who must sign together to approve a domain move.{" "}
              <strong>Seq</strong> is the version counter for your steward list — it increases each time the list is updated so old approvals cannot be replayed.
            </div>
          </div>
        )}
      </AdminSection>

      <AdminSection
        title="Steward Quorum Configuration"
        subtitle="Trusted stewards co-sign domain moves so no single stolen server key can hijack your community."
      >
        <form onSubmit={handleSaveQuorum} style={inlineListStyle}>
          <div className="field" style={{ maxWidth: "240px" }}>
            <label className="field-label" htmlFor="quorum-threshold">
              Approvals required
            </label>
            <input
              id="quorum-threshold"
              type="number"
              className="input"
              min={1}
              max={Math.max(1, stewards.length)}
              value={threshold}
              onInput={(e) => setThreshold((e.target as HTMLInputElement).value)}
            />
            <span className="muted" style={{ fontSize: "0.76em" }}>
              Requires {Math.min(Math.max(1, Number(threshold) || 1), Math.max(1, stewards.length))} of {stewards.length} steward(s)
            </span>
          </div>

          {stewards.map((st, idx) => (
            <div
              key={st.localId}
              style={{
                padding: "8px",
                borderRadius: "var(--radius-sm)",
                background: "var(--cf-bg-surface)",
                border: "1px solid var(--cf-border)",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: "0.85em" }}>Steward #{idx + 1}</strong>
                {stewards.length > 1 && (
                  <button
                    type="button"
                    className="btn danger sm"
                    onClick={() => setStewards((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                )}
              </div>
              <div className="settings-grid">
                <input
                  type="text"
                  placeholder="Label (optional)"
                  aria-label={`Steward ${idx + 1} label`}
                  value={st.label}
                  onInput={(e) => updateSteward(idx, { label: (e.target as HTMLInputElement).value })}
                  style={{
                    padding: "6px 8px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--cf-bg-elevated)",
                    border: "1px solid var(--cf-border)",
                  }}
                />
                <input
                  type="text"
                  placeholder="96-char hex fingerprint"
                  aria-label={`Steward ${idx + 1} fingerprint`}
                  value={st.steward_sig_fp}
                  onInput={(e) =>
                    updateSteward(idx, { steward_sig_fp: (e.target as HTMLInputElement).value })
                  }
                  style={{
                    padding: "6px 8px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--cf-bg-elevated)",
                    border: "1px solid var(--cf-border)",
                    fontFamily: "var(--font-mono)",
                    fontSize: "0.82em",
                  }}
                />
              </div>
              <input
                type="text"
                placeholder="Base64 public signing key"
                aria-label={`Steward ${idx + 1} public key`}
                value={st.steward_sig_pub}
                onInput={(e) =>
                  updateSteward(idx, { steward_sig_pub: (e.target as HTMLInputElement).value })
                }
                style={{
                  padding: "6px 8px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--cf-bg-elevated)",
                  border: "1px solid var(--cf-border)",
                  fontFamily: "var(--font-mono)",
                  fontSize: "0.82em",
                }}
              />
            </div>
          ))}

          <div style={{ ...actionGroupStyle, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn sm"
              disabled={stewards.length >= 16}
              onClick={() =>
                setStewards((prev) => [...prev, makeLocalSteward()])
              }
            >
              Add steward
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => void handleAddCurrentDevice()}
            >
              Add Current Device
            </button>
            {staffUsers.length > 0 && (
              <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <select
                  className="select"
                  aria-label="Select server admin or owner to add as steward"
                  value={selectedStaffId}
                  onChange={(e) => setSelectedStaffId((e.target as HTMLSelectElement).value)}
                >
                  <option value="">Add Server Admin / Owner…</option>
                  {staffUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.display_name} ({u.role})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy || !selectedStaffId}
                  onClick={() => void handleAddStaffMember()}
                >
                  Add
                </button>
              </div>
            )}
            <button type="submit" className="btn primary sm" disabled={busy}>
              Save quorum
            </button>
          </div>
        </form>
      </AdminSection>

      <AdminSection
        title="Announce Domain Move Certificate"
        subtitle="Publish a signed certificate directing clients and peers to a new server address."
      >
        <form onSubmit={handleAnnounceCert} style={inlineListStyle}>
          <div className="field">
            <label className="field-label" htmlFor="mig-cert-json">
              Signed certificate JSON
            </label>
            <textarea
              id="mig-cert-json"
              rows={4}
              value={certJson}
              onInput={(e) => setCertJson((e.target as HTMLTextAreaElement).value)}
              placeholder='{"community_id": "...", "old_domain": "...", "new_domain": "..."}'
              style={{ fontFamily: "var(--font-mono)", fontSize: "0.82em" }}
            />
          </div>
          <div style={actionGroupStyle}>
            <button type="submit" className="btn primary sm" disabled={busy || !certJson.trim()}>
              Announce certificate
            </button>
          </div>
        </form>
      </AdminSection>

      <AdminSection
        title="Restore Community from Backup"
        subtitle="Also known as Re-Pitch: restore encrypted channels, keys, and message history from a local JSON backup snapshot (strict 25 MiB cap)."
      >
        <AdminBanner
          kind="warning"
          message="Warning: Restoring onto a non-empty server may overwrite or conflict with existing channels, keys, and data. Use a fresh recovery server whenever possible."
        />
        {!isOwner ? (
          <div className="muted" style={{ fontSize: "0.86em" }}>
            Only the server Owner can restore a community from a backup snapshot.
          </div>
        ) : (
          <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
            <input
              type="file"
              accept="application/json,.json"
              aria-label="Choose community snapshot JSON file"
              disabled={busy}
              onChange={(e) => void handleRepitchFile(e)}
            />
            {repitchBundle && (
              <button
                type="button"
                className="btn danger sm"
                disabled={busy}
                onClick={handleConfirmRepitch}
              >
                Restore {repitchFileName ?? "snapshot"}
              </button>
            )}
          </div>
        )}
      </AdminSection>
    </div>
  );
}
