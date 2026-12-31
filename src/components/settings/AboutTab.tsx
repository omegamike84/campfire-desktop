import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "preact/hooks";
import {
  downloadAndVerifyRelease,
  pickSavePath,
  type DownloadReleaseResult,
} from "../../sdk/tauriAdapters";
import { sanitizeDownloadFilename } from "../../utils/filename";
import type { DesktopPreferences } from "../../types";

export function deriveReleaseFilename(downloadUrl: string | null, version: string | null): string {
  if (downloadUrl) {
    try {
      const u = new URL(downloadUrl);
      const last = u.pathname.split("/").filter(Boolean).pop();
      if (last) return sanitizeDownloadFilename(last);
    } catch {
      // fall through to default
    }
  }
  return sanitizeDownloadFilename(`campfire-desktop-${version || "update"}.bin`);
}

interface UpdateCheckResult {
  status: "up_to_date" | "update_available" | "unconfigured";
  current_version: string;
  latest_version: string | null;
  download_url: string | null;
  sha384: string | null;
  size_bytes: number | null;
  release_notes: string | null;
  published_at: string | null;
  expires_at?: string | null;
  stale_warning?: string | null;
  verified_signature: boolean;
}

interface AboutTabProps {
  prefs: DesktopPreferences;
  onUpdatePrefs: (patch: Partial<DesktopPreferences>) => void;
}

export function AboutTab({ prefs, onUpdatePrefs }: AboutTabProps) {
  const [rssKb, setRssKb] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadedInfo, setDownloadedInfo] = useState<DownloadReleaseResult | null>(null);
  const [updateErr, setUpdateErr] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);

  const refreshRss = async () => {
    setBusy(true);
    try {
      const kb = await invoke<number>("get_process_rss_kb");
      setRssKb(Number.isFinite(kb) ? kb : null);
    } catch {
      setRssKb(null);
    } finally {
      setBusy(false);
    }
  };

  const [appVersion, setAppVersion] = useState("0.1.0");
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    void import("@tauri-apps/api/app")
      .then((m) => m.getVersion())
      .then((v) => {
        if (v) setAppVersion(v);
      })
      .catch(() => {});
  }, []);

  const checkForUpdates = async () => {
    setUpdateBusy(true);
    setUpdateErr(null);
    try {
      const res = await invoke<UpdateCheckResult>("updater_check_update", {
        manifestUrl: null,
        currentVersion: appVersion,
      });
      setUpdateInfo(res);
      setDownloadedInfo(null);
    } catch (err) {
      setUpdateErr(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdateBusy(false);
    }
  };

  const handleDownloadAndVerify = async () => {
    if (!updateInfo || updateInfo.status !== "update_available" || !updateInfo.verified_signature) {
      return;
    }
    setDownloadBusy(true);
    setUpdateErr(null);
    setDownloadedInfo(null);
    try {
      const suggested = deriveReleaseFilename(updateInfo.download_url, updateInfo.latest_version);
      const picked = await pickSavePath(suggested);
      if (!picked) return;
      const saved = await downloadAndVerifyRelease({
        manifestUrl: null,
        currentVersion: appVersion,
        saveToken: picked.token,
      });
      setDownloadedInfo(saved);
    } catch (err) {
      setUpdateErr(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadBusy(false);
    }
  };

  useEffect(() => {
    void refreshRss();
  }, []);

  const rssLabel =
    rssKb === null
      ? "Unavailable"
      : rssKb === 0
        ? "Not reported on this OS"
        : `${(rssKb / 1024).toFixed(1)} MiB (${rssKb.toLocaleString()} KiB)`;

  return (
    <div className="stack" style={{ gap: "14px" }}>
      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Campfire Desktop</span>
          <span className="trust-pill verified">v{appVersion}</span>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: "0.84em" }}>
          Multi-account post-quantum end-to-end encrypted desktop hangout client built on Tauri v2, pure-Rust cryptography, Preact, and <code>@campfire/sdk</code>.
        </p>
        <div className="settings-grid">
          <div className="field">
            <span className="field-label">Version</span>
            <div>{appVersion}</div>
          </div>
          <div className="field">
            <span className="field-label">License</span>
            <div>Apache-2.0</div>
          </div>
          <div className="field">
            <span className="field-label">Cryptography Suite</span>
            <div>ML-KEM-768 + ML-DSA-65 + AES-256-GCM + X25519 + Ed25519</div>
          </div>
          <div className="field">
            <span className="field-label">Key Derivation</span>
            <div>Argon2id (pure-Rust) + HKDF-SHA-384</div>
          </div>
        </div>
      </div>

      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Software Updates</span>
          <button
            type="button"
            className="btn sm"
            disabled={updateBusy}
            onClick={() => void checkForUpdates()}
          >
            {updateBusy ? "Checking…" : "Check for Updates"}
          </button>
        </div>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={Boolean(prefs.auto_check_updates)}
            onChange={(e) =>
              onUpdatePrefs({ auto_check_updates: (e.target as HTMLInputElement).checked })
            }
          />
          Check for updates on startup (off by default — zero unsolicited network requests)
        </label>
        <div className="muted" style={{ fontSize: "0.78em" }}>
          Update manifests are verified offline against a hybrid <code>Ed25519 + ML-DSA-65</code> release signature with HTTPS-only transport and anti-downgrade semver checks.
        </div>
        {updateErr && (
          <div className="alert alert-danger" role="alert">
            {updateErr}
          </div>
        )}
        {updateInfo?.stale_warning && (
          <div className="alert alert-warning" role="alert">
            {updateInfo.stale_warning}
          </div>
        )}
        {updateInfo && updateInfo.status === "unconfigured" && (
          <div className="muted" style={{ fontSize: "0.8em" }}>
            Signed update channel is not configured in this build (you are running v{updateInfo.current_version}).
          </div>
        )}
        {updateInfo && updateInfo.status === "up_to_date" && (
          <div className="alert" role="status">
            Verified: you are up to date on v{updateInfo.current_version}.
          </div>
        )}
        {updateInfo && updateInfo.status === "update_available" && (
          <div className="stack" style={{ gap: "4px", fontSize: "0.82em" }}>
            <div>
              <strong>Update available: v{updateInfo.latest_version}</strong>{" "}
              {updateInfo.verified_signature ? (
                <span className="trust-pill verified">PQ Signature Verified</span>
              ) : (
                <span className="alert alert-danger" role="alert">
                  Signature NOT verified — do not install
                </span>
              )}
            </div>
            {updateInfo.release_notes && <div className="muted">{updateInfo.release_notes}</div>}
            {updateInfo.download_url && (
              <div className="row-start" style={{ gap: "6px", flexWrap: "wrap" }}>
                <code style={{ fontSize: "0.75em", wordBreak: "break-all" }}>
                  {updateInfo.download_url}
                </code>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(updateInfo.download_url ?? "")
                      .then(() => {
                        setCopiedUrl(true);
                        window.setTimeout(() => setCopiedUrl(false), 2000);
                      })
                      .catch(() => setUpdateErr("Could not copy URL to clipboard."));
                  }}
                >
                  {copiedUrl ? "Copied!" : "Copy URL"}
                </button>
                {updateInfo.verified_signature && (
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={downloadBusy}
                    onClick={() => void handleDownloadAndVerify()}
                  >
                    {downloadBusy ? "Downloading & Verifying…" : "Download & Verify Update"}
                  </button>
                )}
              </div>
            )}
            {downloadedInfo && (
              <div className="alert" role="status">
                Verified v{downloadedInfo.version} saved to <code>{downloadedInfo.saved_path}</code>{" "}
                (SHA-384 &amp; PQ signature verified).
              </div>
            )}
          </div>
        )}
      </div>

      <div className="settings-section">
        <div className="row-between">
          <span className="settings-section-title">Memory Diagnostics</span>
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() => void refreshRss()}
          >
            {busy ? "Checking…" : "Refresh"}
          </button>
        </div>
        <div className="field">
          <span className="field-label">Main-Window Process RSS</span>
          <div>{rssLabel}</div>
        </div>
      </div>

      <div className="settings-section">
        <span className="settings-section-title">Third-Party Notices (Summary)</span>
        <div className="stack" style={{ gap: "6px", fontSize: "0.82em" }}>
          <div>
            <strong>Apache-2.0 License:</strong> Campfire Desktop, Campfire SDK, and bundled Tauri core crates are licensed under Apache-2.0.
          </div>
          <div>
            <strong>Kenney Interface Sounds (CC0 1.0 Universal):</strong> Bundled retro notification sounds (<code>buddy_online.ogg</code>, <code>buddy_offline.ogg</code>, <code>message.ogg</code>, <code>ring.ogg</code>) come from Kenney&apos;s Interface Sounds pack, dedicated to the public domain.
          </div>
          <div className="muted">
            See <code>THIRD_PARTY_NOTICES.md</code> in the repository for full attribution details.
          </div>
        </div>
      </div>
    </div>
  );
}
