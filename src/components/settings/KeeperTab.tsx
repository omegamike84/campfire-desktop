import { useEffect, useRef, useState } from "preact/hooks";
import type { AccountRuntimeState } from "../../services/accountManager";
import { formatByteSize } from "../../utils/filename";
import {
  GIB_BYTES,
  MAX_KEEPER_QUOTA_GIB,
  MIN_KEEPER_QUOTA_GIB,
  formatShortTimestamp,
  friendlySettingsError,
} from "./settingsHelpers";

interface KeeperTabProps {
  accounts: AccountRuntimeState[];
  selectedAccountKey: string;
  onSelectAccountKey: (key: string) => void;
  onShowToast?: (message: string, kind?: "info" | "success" | "warning" | "danger") => void;
}

export function KeeperTab({
  accounts,
  selectedAccountKey,
  onSelectAccountKey,
  onShowToast,
}: KeeperTabProps) {
  const account = accounts.find((a) => a.accountKey === selectedAccountKey) ?? accounts[0] ?? null;
  const [status, setStatus] = useState<Record<string, any> | null>(null);
  const [root, setRoot] = useState<Record<string, any> | null>(null);
  const [quotaGib, setQuotaGib] = useState(5);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmUnregister, setConfirmUnregister] = useState(false);
  const loadGenRef = useRef(0);
  const activeKeyRef = useRef<string | null>(account?.accountKey ?? null);
  activeKeyRef.current = account?.accountKey ?? null;

  const load = async (acc: AccountRuntimeState) => {
    const gen = ++loadGenRef.current;
    const expectedKey = acc.accountKey;
    setBusy(true);
    setError(null);
    try {
      const [stRes, rootRes] = await Promise.allSettled([
        acc.client.getKeeperStatus(),
        acc.client.getCommunityRoot(),
      ]);
      if (loadGenRef.current !== gen || activeKeyRef.current !== expectedKey) return;
      if (stRes.status === "fulfilled") {
        setStatus(stRes.value);
        if (typeof stRes.value.quota_bytes === "number" && stRes.value.quota_bytes >= GIB_BYTES) {
          setQuotaGib(
            Math.min(
              MAX_KEEPER_QUOTA_GIB,
              Math.max(MIN_KEEPER_QUOTA_GIB, Math.round(stRes.value.quota_bytes / GIB_BYTES)),
            ),
          );
        }
      } else {
        setError(friendlySettingsError(stRes.reason, "Could not load backup mirror status."));
      }
      if (rootRes.status === "fulfilled") {
        setRoot(rootRes.value);
      }
    } finally {
      if (loadGenRef.current === gen && activeKeyRef.current === expectedKey) {
        setBusy(false);
      }
    }
  };

  useEffect(() => {
    loadGenRef.current += 1;
    setStatus(null);
    setRoot(null);
    setError(null);
    setMsg(null);
    setConfirmUnregister(false);
    if (!account) {
      setBusy(false);
      return;
    }
    void load(account);
    return () => {
      loadGenRef.current += 1;
    };
  }, [account?.accountKey]);

  const handleRegister = async () => {
    if (!account) return;
    const expectedKey = account.accountKey;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await account.client.registerKeeper({
        quota_bytes: quotaGib * GIB_BYTES,
      });
      if (activeKeyRef.current !== expectedKey) return;
      setStatus(res);
      setMsg(`You are now helping back up this server (up to ${quotaGib} GiB).`);
      onShowToast?.("Community backup mirroring enabled.", "success");
    } catch (err) {
      if (activeKeyRef.current !== expectedKey) return;
      setError(friendlySettingsError(err, "Could not enable backup mirroring."));
    } finally {
      if (activeKeyRef.current === expectedKey) setBusy(false);
    }
  };

  const handleUnregister = async () => {
    if (!account) return;
    const expectedKey = account.accountKey;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await account.client.unregisterKeeper();
      if (activeKeyRef.current !== expectedKey) return;
      setConfirmUnregister(false);
      await load(account);
      if (activeKeyRef.current !== expectedKey) return;
      setMsg("Stopped helping back up this server.");
      onShowToast?.("Backup mirroring turned off.", "success");
    } catch (err) {
      if (activeKeyRef.current !== expectedKey) return;
      setError(friendlySettingsError(err, "Could not stop backup mirroring."));
    } finally {
      if (activeKeyRef.current === expectedKey) setBusy(false);
    }
  };

  const handleSnapshot = async () => {
    if (!account) return;
    const expectedKey = account.accountKey;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await account.client.triggerKeeperSnapshot({});
      if (activeKeyRef.current !== expectedKey) return;
      const appended = Number(res.appended ?? 0);
      const headSeq = Number(res.head_seq ?? 0);
      setMsg(`Backup snapshot updated: ${appended} new item${appended === 1 ? "" : "s"} saved (record #${headSeq}).`);
      onShowToast?.("Backup snapshot updated.", "success");
      await load(account);
    } catch (err) {
      if (activeKeyRef.current !== expectedKey) return;
      setError(friendlySettingsError(err, "Could not update the backup snapshot."));
    } finally {
      if (activeKeyRef.current === expectedKey) setBusy(false);
    }
  };

  if (!account) {
    return (
      <div className="settings-section">
        <span className="settings-section-title">Hearth Keeper</span>
        <p className="muted" style={{ margin: 0 }}>
          Connect to a Campfire server to opt in to encrypted community backup mirroring.
        </p>
      </div>
    );
  }

  const registered = Boolean(status?.registered);

  return (
    <div className="stack" style={{ gap: "14px" }}>
      {accounts.length > 1 && (
        <label className="field">
          <span className="field-label">Server</span>
          <select
            className="select"
            aria-label="Select server for Hearth Keeper"
            value={account.accountKey}
            onChange={(e) => onSelectAccountKey((e.target as HTMLSelectElement).value)}
          >
            {accounts.map((acc) => (
              <option key={acc.accountKey} value={acc.accountKey}>
                {acc.payload.server_name} ({acc.payload.server_url})
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Community Backup Mirror (Hearth Keeper)</span>
          <span className={`trust-pill ${registered ? "verified" : "archived"}`}>
            {registered ? "Active Backup Volunteer" : "Not Participating"}
          </span>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: "0.82em" }}>
          A <strong>Hearth Keeper</strong> is a volunteer who stores an encrypted backup copy of a community&apos;s public history so the group can recover if the main server goes offline. The data stays scrambled so you cannot read channels you do not belong to, and <strong>private channels, direct messages, and Delete-on-Delivery DMs are never backed up</strong>.
        </p>

        {error && (
          <div className="alert alert-danger" role="alert">
            {error}
          </div>
        )}
        {msg && (
          <div className="trust-pill verified" role="status">
            {msg}
          </div>
        )}

        <div className="settings-grid">
          <div className="field">
            <span className="field-label">Latest Backup Record</span>
            <div>#{String(status?.head_seq ?? 0)}</div>
          </div>
          <div className="field">
            <span className="field-label">Last Saved on Your Copy</span>
            <div>#{String(status?.last_synced_seq ?? 0)}</div>
          </div>
          <div className="field">
            <span className="field-label">Storage Limit</span>
            <div>
              {typeof status?.quota_bytes === "number"
                ? formatByteSize(status.quota_bytes)
                : "Not set"}
            </div>
          </div>
          <div className="field">
            <span className="field-label">Last Updated</span>
            <div>{formatShortTimestamp(status?.updated_at)}</div>
          </div>
        </div>

        <label className="field">
          <span className="field-label">
            Maximum Disk Space for Backups ({quotaGib} GiB)
          </span>
          <input
            type="range"
            min={MIN_KEEPER_QUOTA_GIB}
            max={MAX_KEEPER_QUOTA_GIB}
            step={1}
            value={quotaGib}
            onInput={(e) => setQuotaGib(Number((e.target as HTMLInputElement).value))}
          />
        </label>

        <div className="pill-row">
          <button
            type="button"
            className="btn sm primary"
            disabled={busy}
            onClick={() => void handleRegister()}
          >
            {registered ? "Update Storage Limit" : "Opt In to Backup Mirroring"}
          </button>
          {registered && (
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => void handleSnapshot()}
            >
              Update Backup Now
            </button>
          )}
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() => void load(account)}
          >
            Refresh
          </button>
          {registered && !confirmUnregister && (
            <button
              type="button"
              className="btn sm danger"
              disabled={busy}
              onClick={() => setConfirmUnregister(true)}
            >
              Stop Mirroring
            </button>
          )}
          {confirmUnregister && (
            <>
              <button
                type="button"
                className="btn sm danger"
                disabled={busy}
                onClick={() => void handleUnregister()}
              >
                Confirm Stop
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => setConfirmUnregister(false)}
              >
                Cancel
              </button>
            </>
          )}
        </div>
      </div>

      {root && (
        <div className="settings-section">
          <span className="settings-section-title">Community Identity Details</span>
          <div className="muted" style={{ fontSize: "0.78em" }}>
            Used to verify that a restored backup really belongs to this server.
          </div>
          <div className="settings-grid">
            <div className="field">
              <span className="field-label">Community ID</span>
              <div className="muted" style={{ wordBreak: "break-all" }}>
                {String(root.community_id ?? root.id ?? "—")}
              </div>
            </div>
            <div className="field">
              <span className="field-label">Server Domain</span>
              <div>{String(root.home_domain ?? account.payload.home_domain)}</div>
            </div>
            <div className="field">
              <span className="field-label">Signing Key Fingerprint</span>
              <div className="muted" style={{ wordBreak: "break-all" }}>
                {String(root.root_fingerprint_sha384 ?? root.fingerprint_sha384 ?? "—").slice(0, 24)}…
              </div>
            </div>
            <div className="field">
              <span className="field-label">Server Moves</span>
              <div>{String(root.migration_seq ?? 0)}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
