import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "preact/hooks";

export function AboutTab() {
  const [rssKb, setRssKb] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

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
          <span className="trust-pill verified">v0.1.0</span>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: "0.84em" }}>
          Multi-account post-quantum end-to-end encrypted desktop hangout client built on Tauri v2, pure-Rust cryptography, Preact, and <code>@campfire/sdk</code>.
        </p>
        <div className="settings-grid">
          <div className="field">
            <span className="field-label">Version</span>
            <div>0.1.0</div>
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
