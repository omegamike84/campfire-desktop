import { useCallback, useEffect, useState } from "preact/hooks";
import type { CampfirePortableClient, ConstellationHub } from "@campfire/sdk/browser";
import { formatAdminError } from "./adminHelpers";
import { AdminBanner, AdminSection, actionGroupStyle, inlineListStyle } from "./adminShared";

interface AdminDiscoveryTabProps {
  client: CampfirePortableClient;
  onToast?: (msg: string) => void;
}

export function AdminDiscoveryTab({ client, onToast }: AdminDiscoveryTabProps) {
  const [nexusUrl, setNexusUrl] = useState("");
  const [listPublicly, setListPublicly] = useState(false);
  const [gossipEnabled, setGossipEnabled] = useState(false);
  const [telemetryOptIn, setTelemetryOptIn] = useState(false);
  const [description, setDescription] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [publicLink, setPublicLink] = useState("");
  const [cachedCards, setCachedCards] = useState(0);
  const [listedChannels, setListedChannels] = useState(0);
  const [hubs, setHubs] = useState<ConstellationHub[]>([]);
  const [newHubUrl, setNewHubUrl] = useState("");

  const [cardPreview, setCardPreview] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, hubRows] = await Promise.all([
        client.getAdminDiscoverySettings(),
        client.listConstellationHubs().catch(() => []),
      ]);
      setNexusUrl(typeof s.nexus_url === "string" ? s.nexus_url : "");
      setListPublicly(Boolean(s.nexus_list_publicly));
      setGossipEnabled(Boolean(s.discovery_gossip_enabled));
      setTelemetryOptIn(Boolean(s.telemetry_opt_in));
      setDescription(typeof s.discovery_description === "string" ? s.discovery_description : "");
      setTagsText(Array.isArray(s.discovery_tags) ? s.discovery_tags.join(", ") : "");
      setPublicLink(typeof s.discovery_public_link === "string" ? s.discovery_public_link : "");
      setCachedCards(Number(s.cached_card_count ?? 0));
      setListedChannels(Number(s.listed_channel_count ?? 0));
      setHubs(Array.isArray(hubRows) ? (hubRows as ConstellationHub[]) : []);
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSave = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      await client.updateAdminDiscoverySettings({
        nexus_url: nexusUrl.trim() || null,
        nexus_list_publicly: listPublicly,
        discovery_gossip_enabled: gossipEnabled,
        telemetry_opt_in: telemetryOptIn,
        discovery_description: description.trim(),
        discovery_tags: tags,
        discovery_public_link: publicLink.trim() || null,
      });
      const msg = "Discovery settings saved.";
      setNotice(msg);
      onToast?.(msg);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGossipSync = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await client.triggerGossipSync();
      setNotice(
        `Peer sync complete: queried ${res.peers_queried ?? 0} peers, verified ${res.cards_verified ?? 0} cards.`,
      );
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleNexusCheckin = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await client.triggerNexusCheckin();
      setNotice(
        `Directory check-in complete (listed: ${res.listed ? "yes" : "no"}, status: ${res.listing_status_code ?? "n/a"}).`,
      );
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLoadCard = async () => {
    setBusy(true);
    setError(null);
    try {
      const card = await client.getServerCard();
      setCardPreview(JSON.stringify(card, null, 2));
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAddHub = async (e: Event) => {
    e.preventDefault();
    if (!newHubUrl.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await client.addConstellationHub({ nexus_url: newHubUrl.trim() });
      setNewHubUrl("");
      setNotice("Constellation hub added (all 3 toggles default OFF).");
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleHub = async (
    hubId: string,
    patch: { send_telemetry?: boolean; list_publicly?: boolean; enable_constellation_dms?: boolean },
  ) => {
    setBusy(true);
    setError(null);
    try {
      await client.updateConstellationHub(hubId, patch);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteHub = async (hubId: string) => {
    setBusy(true);
    setError(null);
    try {
      await client.deleteConstellationHub(hubId);
      setNotice("Constellation hub removed.");
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSyncHubs = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await client.syncConstellationHubs();
      setNotice(
        `Constellation sync: ${res.synced ?? 0} synced, ${res.failed_over ?? 0} failed over, ${res.failed_back ?? 0} failed back.`,
      );
      await loadAll();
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
        title="Discovery & Directory Settings"
        subtitle={`${cachedCards} cached peer cards · ${listedChannels} publicly listed channels`}
        action={
          <button type="button" className="btn sm" onClick={() => void loadAll()} disabled={loading}>
            Refresh
          </button>
        }
      >
        <form onSubmit={handleSave} style={inlineListStyle}>
          <div className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="disc-nexus">
                Directory relay URL (optional)
              </label>
              <input
                id="disc-nexus"
                type="text"
                value={nexusUrl}
                onInput={(e) => setNexusUrl((e.target as HTMLInputElement).value)}
                placeholder="https://nexus.campfire.example"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="disc-link">
                Public invite / website link
              </label>
              <input
                id="disc-link"
                type="text"
                value={publicLink}
                onInput={(e) => setPublicLink((e.target as HTMLInputElement).value)}
                placeholder="https://community.example"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="disc-tags">
                Tags (comma-separated)
              </label>
              <input
                id="disc-tags"
                type="text"
                value={tagsText}
                onInput={(e) => setTagsText((e.target as HTMLInputElement).value)}
                placeholder="gaming, cozy, open-source"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="disc-desc">
                Short description
              </label>
              <input
                id="disc-desc"
                type="text"
                value={description}
                onInput={(e) => setDescription((e.target as HTMLInputElement).value)}
                placeholder="Describe your community in a sentence"
              />
            </div>
          </div>

          <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "0.88em" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={gossipEnabled}
                onChange={(e) => setGossipEnabled((e.target as HTMLInputElement).checked)}
              />
              Share cards with peered servers
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={listPublicly}
                onChange={(e) => setListPublicly((e.target as HTMLInputElement).checked)}
              />
              List publicly on directory relay
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={telemetryOptIn}
                onChange={(e) => setTelemetryOptIn((e.target as HTMLInputElement).checked)}
              />
              Opt in to anonymous server counts
            </label>
          </div>

          <div style={actionGroupStyle}>
            <button type="submit" className="btn primary sm" disabled={busy}>
              Save discovery settings
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void handleGossipSync()}>
              Sync peers now
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void handleNexusCheckin()}>
              Check in with directory
            </button>
          </div>
        </form>
      </AdminSection>

      <AdminSection
        title="Constellation Supernode Hubs"
        subtitle={`${hubs.length}/5 configured hubs · independent opt-in per Nexus`}
        action={
          <button
            type="button"
            className="btn sm"
            disabled={busy || hubs.length === 0}
            onClick={() => void handleSyncHubs()}
          >
            Sync hubs
          </button>
        }
      >
        <form onSubmit={handleAddHub} style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <input
            type="text"
            value={newHubUrl}
            onInput={(e) => setNewHubUrl((e.target as HTMLInputElement).value)}
            placeholder="https://nexus-2.example.org"
            aria-label="Constellation hub URL"
            style={{ flex: "1 1 260px" }}
            disabled={busy || hubs.length >= 5}
          />
          <button type="submit" className="btn primary sm" disabled={busy || hubs.length >= 5}>
            Add hub
          </button>
        </form>
        {hubs.length === 0 ? (
          <div className="muted" style={{ fontSize: "0.86em" }}>
            No Constellation hubs configured. Add up to 5 Nexus supernodes for cross-server DMs and auto-failover.
          </div>
        ) : (
          <div style={{ display: "grid", gap: "10px" }}>
            {hubs.map((hub) => {
              const fpShort = hub.nexus_id ? `${hub.nexus_id.slice(0, 12)}…` : "Unpinned";
              const onFailover = Boolean(hub.active_failover_url);
              return (
                <div
                  key={hub.id}
                  style={{
                    padding: "10px",
                    borderRadius: "var(--radius-sm)",
                    border: "1px solid var(--cf-border)",
                    background: "var(--cf-surface-raised)",
                    display: "grid",
                    gap: "6px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                    <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                      <strong>{hub.nexus_url}</strong>
                      <span className="muted" style={{ fontSize: "0.8em" }}>{fpShort}</span>
                      <span
                        className="muted"
                        style={{
                          fontSize: "0.78em",
                          padding: "2px 6px",
                          borderRadius: "var(--radius-sm)",
                          border: "1px solid var(--cf-border)",
                        }}
                      >
                        {onFailover ? `Failover: ${hub.active_failover_url}` : "Primary active"}
                      </span>
                      <span className="muted" style={{ fontSize: "0.78em" }}>
                        {hub.endorsed_mesh_peers_count} endorsed peers
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      onClick={() => void handleDeleteHub(hub.id)}
                    >
                      Remove
                    </button>
                  </div>
                  <div style={{ display: "flex", gap: "14px", flexWrap: "wrap", fontSize: "0.84em" }}>
                    <label style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                      <input
                        type="checkbox"
                        checked={hub.send_telemetry}
                        disabled={busy}
                        onChange={(e) =>
                          void handleToggleHub(hub.id, {
                            send_telemetry: (e.target as HTMLInputElement).checked,
                          })
                        }
                      />
                      Telemetry
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                      <input
                        type="checkbox"
                        checked={hub.list_publicly}
                        disabled={busy}
                        onChange={(e) =>
                          void handleToggleHub(hub.id, {
                            list_publicly: (e.target as HTMLInputElement).checked,
                          })
                        }
                      />
                      Public Directory
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                      <input
                        type="checkbox"
                        checked={hub.enable_constellation_dms}
                        disabled={busy}
                        onChange={(e) =>
                          void handleToggleHub(hub.id, {
                            enable_constellation_dms: (e.target as HTMLInputElement).checked,
                          })
                        }
                      />
                      Constellation DMs
                    </label>
                  </div>
                  {(hub.voucher_expires_at || hub.last_error) && (
                    <div className="muted" style={{ fontSize: "0.78em" }}>
                      {hub.voucher_expires_at ? `Voucher expires: ${hub.voucher_expires_at}` : ""}
                      {hub.voucher_expires_at && hub.last_error ? " · " : ""}
                      {hub.last_error ? `Status: ${hub.last_error}` : ""}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </AdminSection>

      <AdminSection
        title="Server Card Preview"
        subtitle="Inspect the signed public card shared with peers and visitors."
        action={
          <button type="button" className="btn sm" disabled={busy} onClick={() => void handleLoadCard()}>
            Load server card
          </button>
        }
      >
        {cardPreview ? (
          <pre
            style={{
              margin: 0,
              padding: "10px",
              borderRadius: "var(--radius-sm)",
              background: "var(--cf-code-bg)",
              border: "1px solid var(--cf-border)",
              fontSize: "0.78em",
              overflowX: "auto",
              maxHeight: "260px",
            }}
          >
            {cardPreview}
          </pre>
        ) : (
          <div className="muted" style={{ fontSize: "0.86em" }}>
            Click &ldquo;Load server card&rdquo; to inspect the signed metadata advertised by this server.
          </div>
        )}
      </AdminSection>
    </div>
  );
}
