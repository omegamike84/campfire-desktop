import { useCallback, useEffect, useState } from "preact/hooks";
import type { CampfirePortableClient, Channel, PortalBinding } from "@campfire/sdk/browser";
import {
  FEDERATION_POSTURES,
  deriveFederationPosture,
  formatAdminError,
  formatDateTime,
  postureToSettingsPatch,
  type FederationPostureId,
} from "./adminHelpers";
export {
  FEDERATION_POSTURES,
  deriveFederationPosture,
  postureToSettingsPatch,
  type FederationPostureId,
};
import {
  AdminBanner,
  AdminEmptyState,
  AdminSection,
  actionGroupStyle,
  inlineListStyle,
  tableRowStyle,
  type PendingConfirm,
} from "./adminShared";

interface PeerRow {
  domain: string;
  base_url: string;
  community_name: string;
  fingerprint_sha384: string;
  status: string;
  allow_campfires: boolean;
  allow_text_channels: boolean;
  allow_stream_broadcast: boolean;
  max_concurrent_guests: number;
}

interface DomainRuleRow {
  domain: string;
  rule: string;
  reason: string | null;
  expires_at?: string | null;
}

interface SpamSignalRow {
  origin_domain: string;
  unique_reporters_24h: number;
  total_signals: number;
  latest_signal_at: string;
  issuer_nexus_id: string | null;
  issuer_nexus_url: string | null;
  is_blocked: boolean;
  block_expires_at: string | null;
  block_reason: string | null;
}

interface OutboxRow {
  id: string;
  target_domain: string;
  endpoint_path: string;
  status: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  updated_at: string;
}

interface AdminFederationTabProps {
  client: CampfirePortableClient;
  channels: Channel[];
  onConfirm: (cfg: PendingConfirm) => void;
  onToast?: (msg: string) => void;
}

function formatPeerStatus(status: string): string {
  switch ((status ?? "").toLowerCase()) {
    case "active":
      return "Active";
    case "suspended":
      return "Suspended";
    case "pending":
      return "Pending";
    case "error":
      return "Error";
    default:
      return status ? status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ") : "Unknown";
  }
}

function formatDomainRule(rule: string): string {
  switch ((rule ?? "").toLowerCase()) {
    case "block":
      return "Blocked";
    case "allow":
      return "Allowed";
    default:
      return rule ? rule.charAt(0).toUpperCase() + rule.slice(1).replace(/_/g, " ") : "Rule";
  }
}

function formatOutboxStatus(status: string): string {
  switch ((status ?? "").toLowerCase()) {
    case "pending":
      return "Queued";
    case "queued":
      return "Queued";
    case "retrying":
      return "Retrying";
    case "delivered":
      return "Delivered";
    case "failed":
    case "permanent_failure":
      return "Failed";
    default:
      return status ? status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ") : "Unknown";
  }
}

export function AdminFederationTab({ client, channels, onConfirm, onToast }: AdminFederationTabProps) {
  const [fedEnabled, setFedEnabled] = useState(true);
  const [dmPolicy, setDmPolicy] = useState("peered_only");
  const [allowContactCardDms, setAllowContactCardDms] = useState(false);
  const [defaultDiscoverability, setDefaultDiscoverability] = useState<
    "leases_only" | "constellation" | "anyone"
  >("leases_only");
  const [allowNexusFallback, setAllowNexusFallback] = useState(false);
  const [minDomainAgeHours, setMinDomainAgeHours] = useState("0");
  const [introPowBits, setIntroPowBits] = useState("0");
  const [introPowMode, setIntroPowMode] = useState<"fixed" | "auto">("fixed");
  const [coldOriginLimit, setColdOriginLimit] = useState("15");
  const [coldSenderLimit, setColdSenderLimit] = useState("4");
  const [maxPendingOrigin, setMaxPendingOrigin] = useState("25");
  const [spamThreshold, setSpamThreshold] = useState("3");
  const [spamCooldownDays, setSpamCooldownDays] = useState("7");
  const [posture, setPosture] = useState<FederationPostureId>("peered_cards");
  const [peers, setPeers] = useState<PeerRow[]>([]);
  const [rules, setRules] = useState<DomainRuleRow[]>([]);
  const [spamSignals, setSpamSignals] = useState<SpamSignalRow[]>([]);
  const [outbox, setOutbox] = useState<OutboxRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add peer
  const [peerDomain, setPeerDomain] = useState("");
  const [peerBaseUrl, setPeerBaseUrl] = useState("");
  const [peerFingerprint, setPeerFingerprint] = useState("");
  const [peerCampfires, setPeerCampfires] = useState(true);
  const [peerText, setPeerText] = useState(true);
  const [peerStreams, setPeerStreams] = useState(false);
  const [peerMaxGuests, setPeerMaxGuests] = useState("4");

  // Domain rules
  const [ruleDomain, setRuleDomain] = useState("");
  const [ruleType, setRuleType] = useState("block");
  const [ruleReason, setRuleReason] = useState("");

  // Guest moderation
  const [guestHandle, setGuestHandle] = useState("");

  // Per-channel allowlist & portals
  const [selectedChannelId, setSelectedChannelId] = useState(channels[0]?.id ?? "");
  const [channelPeerText, setChannelPeerText] = useState("");
  const [portals, setPortals] = useState<PortalBinding[]>([]);
  const [portalId, setPortalId] = useState("");
  const [portalTargetDomain, setPortalTargetDomain] = useState("");
  const [portalTargetChannelId, setPortalTargetChannelId] = useState("");
  const [portalLabel, setPortalLabel] = useState("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsRes, peersRes, rulesRes, outboxRes, spamRes] = await Promise.all([
        client.getAdminFederationSettings(),
        client.listAdminFederationPeers(),
        client.listFederationDomainRules(),
        client.listFederationOutbox(),
        client.listFederationSpamSignals().catch(() => []),
      ]);
      const nextEnabled = Boolean(settingsRes.federation_enabled);
      const nextPolicy = String(settingsRes.dm_federation_policy ?? "peered_only");
      const nextDisc = String(settingsRes.default_federation_discoverability ?? "leases_only");
      setFedEnabled(nextEnabled);
      setDmPolicy(nextPolicy);
      setAllowContactCardDms(Boolean(settingsRes.allow_contact_card_dms));
      setDefaultDiscoverability(
        nextDisc === "anyone" || nextDisc === "constellation" ? nextDisc : "leases_only",
      );
      setAllowNexusFallback(Boolean(settingsRes.allow_nexus_domain_fallback));
      setMinDomainAgeHours(String(settingsRes.min_constellation_domain_age_hours ?? 0));
      setIntroPowBits(String(settingsRes.s2s_intro_pow_difficulty_bits ?? 0));
      setIntroPowMode(settingsRes.s2s_intro_pow_mode === "auto" ? "auto" : "fixed");
      setColdOriginLimit(String(settingsRes.s2s_cold_intro_origin_limit_per_hour ?? 15));
      setColdSenderLimit(String(settingsRes.s2s_cold_intro_sender_limit_per_hour ?? 4));
      setMaxPendingOrigin(String(settingsRes.max_pending_inbound_requests_per_origin ?? 25));
      setSpamThreshold(String(settingsRes.spam_circuit_breaker_unique_users ?? 3));
      setSpamCooldownDays(String(settingsRes.spam_circuit_breaker_cooldown_days ?? 7));
      setPosture(
        deriveFederationPosture({
          federation_enabled: nextEnabled,
          dm_federation_policy: nextPolicy,
        }),
      );
      setPeers(Array.isArray(peersRes) ? (peersRes as PeerRow[]) : []);
      setRules(Array.isArray(rulesRes) ? (rulesRes as DomainRuleRow[]) : []);
      setSpamSignals(Array.isArray(spamRes) ? (spamRes as SpamSignalRow[]) : []);
      setOutbox(Array.isArray(outboxRes) ? (outboxRes as OutboxRow[]) : []);
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (channels.length === 0) return;
    if (!selectedChannelId || !channels.some((c) => c.id === selectedChannelId)) {
      setSelectedChannelId(channels[0].id);
    }
  }, [channels, selectedChannelId]);

  useEffect(() => {
    if (!selectedChannelId) return;
    let cancelled = false;
    Promise.all([
      client.getChannelFederationPeers(selectedChannelId).catch(() => null),
      client.listPortals(selectedChannelId).catch(() => []),
    ]).then(([allowRes, portalRows]) => {
      if (cancelled) return;
      const list = Array.isArray(allowRes?.peer_domains) ? (allowRes.peer_domains as string[]) : [];
      setChannelPeerText(list.join(", "));
      setPortals(Array.isArray(portalRows) ? portalRows : []);
    });
    return () => {
      cancelled = true;
    };
  }, [client, selectedChannelId]);

  const handleSelectPosture = (next: FederationPostureId) => {
    const preset = postureToSettingsPatch(next);
    setPosture(next);
    setFedEnabled(preset.federation_enabled);
    setDmPolicy(preset.dm_federation_policy);
    setAllowContactCardDms(preset.allow_contact_card_dms);
    setDefaultDiscoverability(preset.default_federation_discoverability);
  };

  const handleSaveSettings = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const parsedBits = Number(introPowBits) || 0;
      const updated = await client.updateAdminFederationSettings({
        federation_enabled: fedEnabled,
        dm_federation_policy: dmPolicy,
        allow_contact_card_dms: allowContactCardDms,
        default_federation_discoverability: defaultDiscoverability,
        allow_nexus_domain_fallback: allowNexusFallback,
        min_constellation_domain_age_hours: Math.max(0, Math.min(720, Number(minDomainAgeHours) || 0)),
        s2s_intro_pow_difficulty_bits: parsedBits === 0 ? 0 : Math.max(16, Math.min(24, parsedBits)),
        s2s_intro_pow_mode: introPowMode,
        s2s_cold_intro_origin_limit_per_hour: Math.max(1, Math.min(1000, Number(coldOriginLimit) || 15)),
        s2s_cold_intro_sender_limit_per_hour: Math.max(1, Math.min(200, Number(coldSenderLimit) || 4)),
        max_pending_inbound_requests_per_origin: Math.max(1, Math.min(1000, Number(maxPendingOrigin) || 25)),
        spam_circuit_breaker_unique_users: Math.max(0, Math.min(100, Number(spamThreshold) || 0)),
        spam_circuit_breaker_cooldown_days: Math.max(1, Math.min(365, Number(spamCooldownDays) || 7)),
      });
      if (updated && typeof updated === "object") {
        setPosture(
          deriveFederationPosture({
            federation_enabled: Boolean(updated.federation_enabled ?? fedEnabled),
            dm_federation_policy: String(updated.dm_federation_policy ?? dmPolicy),
          }),
        );
      }
      const msg = "Federation policy saved.";
      setNotice(msg);
      onToast?.(msg);
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAddPeer = async (e: Event) => {
    e.preventDefault();
    if (!peerDomain.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, any> = {
        domain: peerDomain.trim().toLowerCase(),
        allow_campfires: peerCampfires,
        allow_text_channels: peerText,
        allow_stream_broadcast: peerStreams,
        max_concurrent_guests: Math.min(64, Math.max(0, Number(peerMaxGuests) || 4)),
      };
      if (peerBaseUrl.trim()) payload.base_url = peerBaseUrl.trim();
      if (peerFingerprint.trim()) payload.expected_fingerprint_sha384 = peerFingerprint.trim().toLowerCase();
      await client.addAdminFederationPeer(payload);
      setPeerDomain("");
      setPeerBaseUrl("");
      setPeerFingerprint("");
      setNotice("Peer server added.");
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePeerCap = async (peer: PeerRow, field: "allow_campfires" | "allow_text_channels" | "allow_stream_broadcast") => {
    setBusy(true);
    setError(null);
    try {
      await client.updateAdminFederationPeer(peer.domain, { [field]: !peer[field] });
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSuspendToggle = async (peer: PeerRow) => {
    const isSuspended = peer.status === "suspended";
    setBusy(true);
    setError(null);
    try {
      if (isSuspended) {
        await client.unsuspendAdminFederationPeer(peer.domain);
      } else {
        await client.suspendAdminFederationPeer(peer.domain);
      }
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePeer = (peer: PeerRow) => {
    onConfirm({
      title: `Remove peer ${peer.domain}?`,
      body: "Guests from this server will be disconnected and future requests will be rejected.",
      confirmLabel: "Remove peer",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          await client.deleteAdminFederationPeer(peer.domain);
          await loadAll();
        } catch (err) {
          setError(formatAdminError(err));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const handleAddRule = async (e: Event) => {
    e.preventDefault();
    if (!ruleDomain.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await client.upsertFederationDomainRule(ruleDomain.trim().toLowerCase(), {
        rule: ruleType,
        reason: ruleReason.trim() || null,
      });
      setRuleDomain("");
      setRuleReason("");
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRule = async (domain: string) => {
    setBusy(true);
    setError(null);
    try {
      await client.deleteFederationDomainRule(domain);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveChannelPeers = async () => {
    if (!selectedChannelId) return;
    const domains = channelPeerText
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await client.setChannelFederationPeers(selectedChannelId, domains);
      setNotice("Saved per-channel allowed peer domains.");
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGuestBan = async (ban: boolean) => {
    const h = guestHandle.trim();
    if (!h) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (ban) {
        await client.banFederatedGuest(h);
        setNotice(`Banned federated guest ${h}.`);
      } else {
        await client.unbanFederatedGuest(h);
        setNotice(`Unbanned federated guest ${h}.`);
      }
      setGuestHandle("");
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRetryOutbox = async (includePermanent: boolean) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await client.retryFederationOutbox(includePermanent);
      setNotice(
        `Outbox retry finished: ${res.delivered ?? 0} delivered, ${res.retried ?? 0} queued, ${res.failed ?? 0} failed.`,
      );
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSavePortal = async (e: Event) => {
    e.preventDefault();
    if (!selectedChannelId || !portalId.trim() || !portalTargetDomain.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await client.putAdminPortal(selectedChannelId, portalId.trim(), {
        targetDomain: portalTargetDomain.trim().toLowerCase(),
        targetChannelId: portalTargetChannelId.trim() || null,
        displayLabel: portalLabel.trim(),
      });
      setPortalId("");
      setPortalTargetDomain("");
      setPortalTargetChannelId("");
      setPortalLabel("");
      const updated = await client.listPortals(selectedChannelId);
      setPortals(updated);
      setNotice("Portal saved.");
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePortal = (pid: string) => {
    if (!selectedChannelId) return;
    onConfirm({
      title: `Remove portal "${pid}"?`,
      body: "Visitors will no longer see this doorway to the target server.",
      confirmLabel: "Remove portal",
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          await client.deleteAdminPortal(selectedChannelId, pid);
          setPortals(await client.listPortals(selectedChannelId));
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

      <AdminSection
        title="Federation Posture"
        subtitle="Choose how this server accepts new cross-server introductions. Existing mutual friends keep persistent pair leases across policy changes."
        action={
          <button type="button" className="btn sm" onClick={() => void loadAll()} disabled={loading}>
            Refresh
          </button>
        }
      >
        <form onSubmit={handleSaveSettings} style={inlineListStyle}>
          <div
            role="radiogroup"
            aria-label="Server federation posture"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: "10px",
            }}
          >
            {FEDERATION_POSTURES.map((opt) => {
              const active = posture === opt.id;
              return (
                <label
                  key={opt.id}
                  className={active ? "card active" : "card"}
                  style={{
                    display: "grid",
                    gap: "4px",
                    padding: "10px 12px",
                    cursor: "pointer",
                    borderWidth: "1px",
                    borderStyle: "solid",
                    borderColor: active ? "var(--cf-accent, var(--accent))" : "var(--cf-border, var(--border))",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <input
                      type="radio"
                      name="federation-posture"
                      value={opt.id}
                      checked={active}
                      onChange={() => handleSelectPosture(opt.id)}
                    />
                    <strong style={{ fontSize: "0.9em" }}>{opt.label}</strong>
                    {opt.badge && (
                      <span className="pill" style={{ fontSize: "0.7em" }}>
                        {opt.badge}
                      </span>
                    )}
                  </div>
                  <span className="muted" style={{ fontSize: "0.78em", lineHeight: 1.35 }}>
                    {opt.description}
                  </span>
                </label>
              );
            })}
          </div>

          <details style={{ marginTop: "6px" }}>
            <summary style={{ cursor: "pointer", fontSize: "0.86em", fontWeight: 600 }}>
              Advanced Policy Overrides
            </summary>
            <div style={{ display: "grid", gap: "10px", paddingTop: "10px" }}>
              <div style={{ display: "flex", gap: "16px", alignItems: "center", flexWrap: "wrap" }}>
                <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.9em" }}>
                  <input
                    type="checkbox"
                    checked={fedEnabled}
                    onChange={(e) => {
                      const next = (e.target as HTMLInputElement).checked;
                      setFedEnabled(next);
                      setPosture(
                        deriveFederationPosture({
                          federation_enabled: next,
                          dm_federation_policy: dmPolicy,
                        }),
                      );
                    }}
                  />
                  Enable server-to-server federation
                </label>
                <div className="field" style={{ minWidth: "220px" }}>
                  <label className="field-label" htmlFor="fed-dm-policy">
                    Direct message policy
                  </label>
                  <select
                    id="fed-dm-policy"
                    value={dmPolicy}
                    onChange={(e) => {
                      const next = (e.target as HTMLSelectElement).value;
                      setDmPolicy(next);
                      setPosture(
                        deriveFederationPosture({
                          federation_enabled: fedEnabled,
                          dm_federation_policy: next,
                        }),
                      );
                    }}
                  >
                    <option value="local_only">Disabled (local members only)</option>
                    <option value="peered_only">Approved peers only</option>
                    <option value="constellation">Constellation mesh &amp; approved peers</option>
                    <option value="open">Open to any verified server</option>
                  </select>
                </div>
                <div className="field" style={{ minWidth: "220px" }}>
                  <label className="field-label" htmlFor="fed-default-disc">
                    Server discoverability ceiling
                  </label>
                  <select
                    id="fed-default-disc"
                    value={defaultDiscoverability}
                    onChange={(e) =>
                      setDefaultDiscoverability(
                        (e.target as HTMLSelectElement).value as
                          | "leases_only"
                          | "constellation"
                          | "anyone",
                      )
                    }
                  >
                    <option value="leases_only">Leases &amp; peers only</option>
                    <option value="constellation">Constellation hubs</option>
                    <option value="anyone">Anyone (open)</option>
                  </select>
                </div>
              </div>
              <div style={{ display: "grid", gap: "2px" }}>
                <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.86em" }}>
                  <input
                    type="checkbox"
                    checked={allowContactCardDms}
                    onChange={(e) => setAllowContactCardDms((e.target as HTMLInputElement).checked)}
                  />
                  Allow PQ Contact Card introductions
                </label>
                <span className="muted" style={{ fontSize: "0.78em" }}>
                  Automatically enabled under Constellation and Open postures. Required only when
                  using Approved peers only with single-use Contact Card links.
                </span>
              </div>
              <div style={{ display: "grid", gap: "2px" }}>
                <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.86em" }}>
                  <input
                    type="checkbox"
                    checked={allowNexusFallback}
                    onChange={(e) => setAllowNexusFallback((e.target as HTMLInputElement).checked)}
                  />
                  Allow Nexus /resolve fallback for DNS domains
                </label>
                <span className="muted" style={{ fontSize: "0.78em" }}>
                  Off by default to prevent leaking failed domain lookups to Constellation hubs.
                  Community ID migrations always resolve via Nexus regardless of this toggle.
                </span>
              </div>
              <div className="settings-grid" style={{ marginTop: "6px" }}>
                <label className="field">
                  <span className="field-label">Min Constellation domain age (hours)</span>
                  <input
                    type="number"
                    min={0}
                    max={720}
                    value={minDomainAgeHours}
                    onInput={(e) => setMinDomainAgeHours((e.target as HTMLInputElement).value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Intro PoW difficulty (0 or 16–24 bits)</span>
                  <input
                    type="number"
                    min={0}
                    max={24}
                    value={introPowBits}
                    onInput={(e) => setIntroPowBits((e.target as HTMLInputElement).value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Intro PoW mode</span>
                  <select
                    value={introPowMode}
                    onChange={(e) =>
                      setIntroPowMode((e.target as HTMLSelectElement).value === "auto" ? "auto" : "fixed")
                    }
                  >
                    <option value="fixed">Fixed</option>
                    <option value="auto">Auto (under high load)</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Cold intros / origin / hour</span>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={coldOriginLimit}
                    onInput={(e) => setColdOriginLimit((e.target as HTMLInputElement).value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Cold intros / sender / hour</span>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={coldSenderLimit}
                    onInput={(e) => setColdSenderLimit((e.target as HTMLInputElement).value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Max pending inbound / origin</span>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={maxPendingOrigin}
                    onInput={(e) => setMaxPendingOrigin((e.target as HTMLInputElement).value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Spam circuit breaker (unique users / 24h)</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={spamThreshold}
                    onInput={(e) => setSpamThreshold((e.target as HTMLInputElement).value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Circuit breaker cooldown (days)</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={spamCooldownDays}
                    onInput={(e) => setSpamCooldownDays((e.target as HTMLInputElement).value)}
                  />
                </label>
              </div>
            </div>
          </details>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="submit" className="btn primary sm" disabled={busy}>
              Save policy
            </button>
          </div>
        </form>
      </AdminSection>

      <AdminSection title="Connected Peer Servers">
        <form onSubmit={handleAddPeer} style={inlineListStyle}>
          <div className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="peer-domain">
                Peer domain
              </label>
              <input
                id="peer-domain"
                type="text"
                required
                value={peerDomain}
                onInput={(e) => setPeerDomain((e.target as HTMLInputElement).value)}
                placeholder="friends.example.org"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="peer-url">
                Base URL (optional override)
              </label>
              <input
                id="peer-url"
                type="text"
                value={peerBaseUrl}
                onInput={(e) => setPeerBaseUrl((e.target as HTMLInputElement).value)}
                placeholder="https://friends.example.org"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="peer-fp">
                Expected fingerprint (96 hex, optional)
              </label>
              <input
                id="peer-fp"
                type="text"
                value={peerFingerprint}
                onInput={(e) => setPeerFingerprint((e.target as HTMLInputElement).value)}
                placeholder="Optional pinning fingerprint"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="peer-guests">
                Max concurrent guests
              </label>
              <input
                id="peer-guests"
                type="number"
                min={0}
                max={64}
                value={peerMaxGuests}
                onInput={(e) => setPeerMaxGuests((e.target as HTMLInputElement).value)}
              />
            </div>
          </div>
          <div style={{ display: "flex", gap: "14px", flexWrap: "wrap", fontSize: "0.86em" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={peerCampfires}
                onChange={(e) => setPeerCampfires((e.target as HTMLInputElement).checked)}
              />
              Allow campfires
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={peerText}
                onChange={(e) => setPeerText((e.target as HTMLInputElement).checked)}
              />
              Allow text channels
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={peerStreams}
                onChange={(e) => setPeerStreams((e.target as HTMLInputElement).checked)}
              />
              Allow stream broadcast
            </label>
            <button type="submit" className="btn primary sm" disabled={busy || !peerDomain.trim()}>
              Add peer
            </button>
          </div>
        </form>

        {peers.length === 0 ? (
          <AdminEmptyState text="No peer servers added yet." />
        ) : (
          <div style={inlineListStyle}>
            {peers.map((p) => (
              <div key={p.domain} style={tableRowStyle}>
                <div style={{ flex: 1, minWidth: "200px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    <strong>{p.domain}</strong>
                    <span className={`trust-pill ${p.status === "suspended" ? "danger" : "verified"}`}>
                      {formatPeerStatus(p.status)}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: "0.79em" }}>
                    {p.community_name} · Max guests: {p.max_concurrent_guests}
                  </div>
                </div>
                <div style={actionGroupStyle}>
                  <button
                    type="button"
                    className={`btn sm ${p.allow_campfires ? "primary" : ""}`}
                    onClick={() => void handleTogglePeerCap(p, "allow_campfires")}
                  >
                    Campfires
                  </button>
                  <button
                    type="button"
                    className={`btn sm ${p.allow_text_channels ? "primary" : ""}`}
                    onClick={() => void handleTogglePeerCap(p, "allow_text_channels")}
                  >
                    Text
                  </button>
                  <button
                    type="button"
                    className={`btn sm ${p.allow_stream_broadcast ? "primary" : ""}`}
                    onClick={() => void handleTogglePeerCap(p, "allow_stream_broadcast")}
                  >
                    Streams
                  </button>
                  <button type="button" className="btn sm" onClick={() => void handleSuspendToggle(p)}>
                    {p.status === "suspended" ? "Unsuspend" : "Suspend"}
                  </button>
                  <button type="button" className="btn danger sm" onClick={() => handleDeletePeer(p)}>
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </AdminSection>

      <AdminSection title="Domain Allow / Block Rules">
        <form onSubmit={handleAddRule} style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <input
            type="text"
            placeholder="domain.example"
            aria-label="Domain for rule"
            value={ruleDomain}
            onInput={(e) => setRuleDomain((e.target as HTMLInputElement).value)}
            style={{
              flex: 1,
              minWidth: "160px",
              padding: "6px 10px",
              borderRadius: "var(--radius-sm)",
              background: "var(--cf-bg-surface)",
              border: "1px solid var(--cf-border)",
            }}
          />
          <select
            aria-label="Rule action"
            value={ruleType}
            onChange={(e) => setRuleType((e.target as HTMLSelectElement).value)}
            style={{
              padding: "6px 8px",
              borderRadius: "var(--radius-sm)",
              background: "var(--cf-bg-surface)",
              border: "1px solid var(--cf-border)",
            }}
          >
            <option value="block">Block</option>
            <option value="allow">Allow</option>
          </select>
          <input
            type="text"
            placeholder="Reason (optional)"
            aria-label="Rule reason"
            value={ruleReason}
            onInput={(e) => setRuleReason((e.target as HTMLInputElement).value)}
            style={{
              flex: 1,
              minWidth: "140px",
              padding: "6px 10px",
              borderRadius: "var(--radius-sm)",
              background: "var(--cf-bg-surface)",
              border: "1px solid var(--cf-border)",
            }}
          />
          <button type="submit" className="btn primary sm" disabled={busy || !ruleDomain.trim()}>
            Save rule
          </button>
        </form>
        {rules.length === 0 ? (
          <AdminEmptyState text="No custom domain rules configured." />
        ) : (
          <div style={inlineListStyle}>
            {rules.map((r) => (
              <div key={r.domain} style={tableRowStyle}>
                <div>
                  <span className={`trust-pill ${r.rule === "block" ? "danger" : "verified"}`}>
                    {formatDomainRule(r.rule)}
                  </span>{" "}
                  <strong>{r.domain}</strong>
                  {r.reason && <span className="muted"> — {r.reason}</span>}
                  {r.expires_at && (
                    <span className="muted" style={{ fontSize: "0.78em" }}>
                      {" "}· expires {formatDateTime(r.expires_at)}
                    </span>
                  )}
                </div>
                <button type="button" className="btn danger sm" onClick={() => void handleDeleteRule(r.domain)}>
                  Delete
                </button>
              </div>
            ))}
          </div>
        )}
      </AdminSection>

      <AdminSection
        title="Flagged Spam Domains"
        subtitle="Domains flagged via 1-click Block & Flag Spam. Submit abuse reports directly to the issuing Nexus hub."
      >
        {spamSignals.length === 0 ? (
          <AdminEmptyState text="No domains have been flagged for spam." />
        ) : (
          <div style={inlineListStyle}>
            {spamSignals.map((sig) => (
              <div key={sig.origin_domain} style={tableRowStyle}>
                <div style={{ flex: 1, minWidth: "200px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    <strong>{sig.origin_domain}</strong>
                    <span className={`trust-pill ${sig.is_blocked ? "danger" : "warning"}`}>
                      {sig.is_blocked ? "Auto-blocked" : `${sig.unique_reporters_24h} flags (24h)`}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: "0.79em" }}>
                    {sig.total_signals} total flag(s)
                    {sig.issuer_nexus_url ? ` · Nexus: ${sig.issuer_nexus_url}` : ""}
                    {sig.block_expires_at ? ` · Cooldown until ${formatDateTime(sig.block_expires_at)}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    setError(null);
                    setNotice(null);
                    void client
                      .reportSpamDomainToNexus(sig.origin_domain, {
                        reason: "spam",
                        nexus_url: sig.issuer_nexus_url ?? undefined,
                      })
                      .then((res) => {
                        const msg = `Submitted abuse report for ${sig.origin_domain} to ${res.nexus_url ?? "Nexus"}.`;
                        setNotice(msg);
                        onToast?.(msg);
                      })
                      .catch((err) => setError(formatAdminError(err)))
                      .finally(() => setBusy(false));
                  }}
                >
                  Submit Abuse Report to Issuing Nexus
                </button>
              </div>
            ))}
          </div>
        )}
      </AdminSection>

      <AdminSection title="Guest Visitor Ban / Unban">
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <input
            type="text"
            placeholder="@user@remote.example"
            aria-label="Federated guest handle"
            value={guestHandle}
            onInput={(e) => setGuestHandle((e.target as HTMLInputElement).value)}
            style={{
              flex: 1,
              minWidth: "200px",
              padding: "6px 10px",
              borderRadius: "var(--radius-sm)",
              background: "var(--cf-bg-surface)",
              border: "1px solid var(--cf-border)",
            }}
          />
          <button type="button" className="btn danger sm" disabled={busy || !guestHandle.trim()} onClick={() => void handleGuestBan(true)}>
            Ban guest
          </button>
          <button type="button" className="btn sm" disabled={busy || !guestHandle.trim()} onClick={() => void handleGuestBan(false)}>
            Unban guest
          </button>
        </div>
      </AdminSection>

      {channels.length > 0 && (
        <AdminSection title="Channel Peer Allowlist & Portals">
          <div className="field">
            <label className="field-label" htmlFor="fed-ch-select">
              Channel
            </label>
            <select
              id="fed-ch-select"
              value={selectedChannelId}
              onChange={(e) => setSelectedChannelId((e.target as HTMLSelectElement).value)}
            >
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  #{ch.name}
                </option>
              ))}
            </select>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <input
              type="text"
              placeholder="peer1.example, peer2.example"
              aria-label="Allowed peer domains for channel"
              value={channelPeerText}
              onInput={(e) => setChannelPeerText((e.target as HTMLInputElement).value)}
              style={{
                flex: 1,
                minWidth: "220px",
                padding: "6px 10px",
                borderRadius: "var(--radius-sm)",
                background: "var(--cf-bg-surface)",
                border: "1px solid var(--cf-border)",
              }}
            />
            <button type="button" className="btn primary sm" disabled={busy} onClick={() => void handleSaveChannelPeers()}>
              Save allowlist
            </button>
          </div>

          <form onSubmit={handleSavePortal} style={inlineListStyle}>
            <div className="settings-grid">
              <input
                type="text"
                placeholder="Portal ID (e.g. tavern-door)"
                aria-label="Portal ID"
                value={portalId}
                onInput={(e) => setPortalId((e.target as HTMLInputElement).value)}
                style={{
                  padding: "6px 10px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--cf-bg-surface)",
                  border: "1px solid var(--cf-border)",
                }}
              />
              <input
                type="text"
                placeholder="Target server domain"
                aria-label="Portal target domain"
                value={portalTargetDomain}
                onInput={(e) => setPortalTargetDomain((e.target as HTMLInputElement).value)}
                style={{
                  padding: "6px 10px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--cf-bg-surface)",
                  border: "1px solid var(--cf-border)",
                }}
              />
              <input
                type="text"
                placeholder="Target channel UUID (optional)"
                aria-label="Portal target channel ID"
                value={portalTargetChannelId}
                onInput={(e) => setPortalTargetChannelId((e.target as HTMLInputElement).value)}
                style={{
                  padding: "6px 10px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--cf-bg-surface)",
                  border: "1px solid var(--cf-border)",
                }}
              />
              <input
                type="text"
                placeholder="Display label (optional)"
                aria-label="Portal display label"
                value={portalLabel}
                onInput={(e) => setPortalLabel((e.target as HTMLInputElement).value)}
                style={{
                  padding: "6px 10px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--cf-bg-surface)",
                  border: "1px solid var(--cf-border)",
                }}
              />
            </div>
            <div style={actionGroupStyle}>
              <button
                type="submit"
                className="btn primary sm"
                disabled={busy || !portalId.trim() || !portalTargetDomain.trim()}
              >
                Save portal
              </button>
            </div>
          </form>

          {portals.length === 0 ? (
            <AdminEmptyState text="No portals attached to this channel." />
          ) : (
            <div style={inlineListStyle}>
              {portals.map((pt) => (
                <div key={pt.portal_id} style={tableRowStyle}>
                  <div>
                    <strong>{pt.display_label || pt.portal_id}</strong>{" "}
                    <span className="muted" style={{ fontSize: "0.8em" }}>
                      → {pt.target_domain}
                      {pt.target_channel_id ? ` (${pt.target_channel_id.slice(0, 8)}…)` : ""}
                    </span>
                  </div>
                  <button type="button" className="btn danger sm" onClick={() => handleDeletePortal(pt.portal_id)}>
                    Delete
                  </button>
                </div>
              ))}
            </div>
          )}
        </AdminSection>
      )}

      <AdminSection
        title="Delivery Outbox"
        subtitle="Inspect queued or failed messages heading to peer servers."
        action={
          <div style={actionGroupStyle}>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void handleRetryOutbox(false)}>
              Retry queued
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void handleRetryOutbox(true)}>
              Retry all (incl. failed)
            </button>
          </div>
        }
      >
        {outbox.length === 0 ? (
          <AdminEmptyState text="Outbox is empty — all deliveries are caught up." />
        ) : (
          <div style={inlineListStyle}>
            {outbox.map((item) => (
              <div key={item.id} style={tableRowStyle}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    <strong>{item.target_domain}</strong>
                    <span className={`trust-pill ${item.status === "failed" || item.status === "permanent_failure" ? "danger" : "warning"}`}>
                      {formatOutboxStatus(item.status)}
                    </span>
                    <span className="muted" style={{ fontSize: "0.79em" }}>
                      {item.attempts}/{item.max_attempts} attempts · {formatDateTime(item.updated_at)}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: "0.79em", fontFamily: "var(--font-mono)" }}>
                    {item.endpoint_path}
                    {item.last_error ? ` — ${item.last_error}` : ""}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </AdminSection>
    </div>
  );
}
