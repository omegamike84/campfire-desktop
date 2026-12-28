import { useCallback, useEffect, useState } from "preact/hooks";
import type { CampfirePortableClient } from "@campfire/sdk/browser";
import { formatAdminError, formatBytes, formatUptime } from "./adminHelpers";
import {
  AdminBanner,
  AdminEmptyState,
  AdminSection,
  AdminStatCard,
  inlineListStyle,
} from "./adminShared";

interface HealthPayload {
  status: string;
  server_version: string;
  pqc_suite_version: string;
  uptime_seconds: number;
  database: { ok: boolean; latency_ms: number; alembic_revision: string | null };
  livekit: { ok: boolean; configured: boolean; detail: string };
  realtime: {
    active_ws_connections: number;
    active_rooms: number;
    active_occupants: number;
    active_streams: number;
  };
  storage: {
    uploads_bytes: number;
    uploads_file_count: number;
    disk_free_bytes: number;
    disk_total_bytes: number;
  };
  counts: {
    users_active: number;
    channels: number;
    active_devices: number;
  };
}

export function AdminHealthTab({ client }: { client: CampfirePortableClient }) {
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await client.getAdminHealth();
      setHealth(res as HealthPayload);
    } catch (err) {
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const diskPct =
    health && health.storage.disk_total_bytes > 0
      ? Math.round(
          ((health.storage.disk_total_bytes - health.storage.disk_free_bytes) /
            health.storage.disk_total_bytes) *
            100,
        )
      : 0;

  return (
    <div style={inlineListStyle}>
      {error && <AdminBanner kind="error" message={error} onDismiss={() => setError(null)} />}

      <AdminSection
        title="Server Health Diagnostics"
        subtitle="Live operational metrics with no personal messages or secrets."
        action={
          <button type="button" className="btn sm" onClick={() => void loadHealth()} disabled={loading}>
            {loading ? "Checking…" : "Refresh"}
          </button>
        }
      >
        {!health ? (
          <AdminEmptyState text={loading ? "Loading health report…" : "Health metrics unavailable."} />
        ) : (
          <div style={inlineListStyle}>
            <div className="settings-grid">
              <AdminStatCard
                label="Overall Status"
                value={health.status === "healthy" ? "Healthy" : "Degraded"}
                detail={`Version ${health.server_version} · Up ${formatUptime(health.uptime_seconds)}`}
                tone={health.status === "healthy" ? "success" : "warning"}
              />
              <AdminStatCard
                label="Post-Quantum Suite"
                value={health.pqc_suite_version}
                detail="Active cryptographic suite"
              />
              <AdminStatCard
                label="Database"
                value={health.database.ok ? "Connected" : "Unreachable"}
                detail={`${health.database.latency_ms} ms${health.database.alembic_revision ? ` · rev ${health.database.alembic_revision}` : ""}`}
                tone={health.database.ok ? "success" : "danger"}
              />
              <AdminStatCard
                label="Voice / Video (LiveKit)"
                value={
                  health.livekit.ok
                    ? "Reachable"
                    : health.livekit.configured
                      ? "Unreachable"
                      : "Not configured"
                }
                detail={health.livekit.detail}
                tone={health.livekit.ok ? "success" : health.livekit.configured ? "danger" : "warning"}
              />
            </div>

            <div className="settings-grid">
              <AdminStatCard
                label="Live Connections"
                value={`${health.realtime.active_ws_connections}`}
                detail={`${health.realtime.active_rooms} rooms · ${health.realtime.active_occupants} occupants · ${health.realtime.active_streams} streams`}
              />
              <AdminStatCard
                label="Encrypted Storage"
                value={formatBytes(health.storage.uploads_bytes)}
                detail={`${health.storage.uploads_file_count.toLocaleString()} stored blobs`}
              />
              <AdminStatCard
                label="Disk Space"
                value={`${formatBytes(health.storage.disk_free_bytes)} free`}
                detail={`of ${formatBytes(health.storage.disk_total_bytes)} (${diskPct}% used)`}
                tone={diskPct >= 90 ? "danger" : diskPct >= 75 ? "warning" : "neutral"}
              />
              <AdminStatCard
                label="Community Counts"
                value={`${health.counts.users_active} active users`}
                detail={`${health.counts.channels} channels · ${health.counts.active_devices} devices`}
              />
            </div>
          </div>
        )}
      </AdminSection>
    </div>
  );
}
