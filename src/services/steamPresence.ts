import { invoke } from "@tauri-apps/api/core";
import type { RemoteActivity, SteamActivityVisibility } from "../types.ts";
import { sanitizeSingleLineText } from "../utils/chatFormat.ts";

export interface SteamActivityDto {
  app_id: number;
  title: string;
}

export interface SteamAccountTarget {
  accountKey: string;
  serverUrl: string;
  connected: boolean;
}

export interface SteamPresenceConfig {
  enabled: boolean;
  visibility: SteamActivityVisibility;
  excludedServers: string[];
  hiddenAppIds: number[];
}

export const STEAM_POLL_INTERVAL_MS = 7000;

export interface SteamPresenceDeps {
  detectFn?: (hiddenAppIds: number[]) => Promise<SteamActivityDto | null>;
  getAccounts?: () => SteamAccountTarget[];
  sendActivity?: (
    accountKey: string,
    activity: RemoteActivity,
    wireVisibility: "friends_only" | "all_communities",
  ) => boolean | void;
  clearActivity?: (accountKey: string) => void;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  nowIso?: () => string;
  pollIntervalMs?: number;
}

export function sanitizeHiddenAppIds(ids: unknown): number[] {
  if (!Array.isArray(ids)) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const item of ids) {
    const n = Number(item);
    if (!Number.isInteger(n) || n <= 0 || n > 2_147_483_647) continue;
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
    if (out.length >= 256) break;
  }
  return out;
}

export function mapSteamVisibilityToWire(
  visibility: SteamActivityVisibility,
): "friends_only" | "all_communities" {
  return visibility === "server" ? "all_communities" : "friends_only";
}

function normalizeServerOrigin(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const hostname = parsed.hostname.replace(/\.+$/, "");
    const defaultPort =
      (parsed.protocol === "https:" && parsed.port === "443") ||
      (parsed.protocol === "http:" && parsed.port === "80");
    const portPart = parsed.port && !defaultPort ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${hostname}${portPart}`;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

export function isServerExcluded(
  account: SteamAccountTarget,
  excludedServers: string[],
): boolean {
  if (!excludedServers.length) return false;
  const ak = account.accountKey.trim().toLowerCase();
  const origin = normalizeServerOrigin(account.serverUrl);
  return excludedServers.some((entry) => {
    const trimmed = entry.trim().toLowerCase();
    if (!trimmed) return false;
    if (trimmed === ak) return true;
    return origin !== "" && normalizeServerOrigin(trimmed) === origin;
  });
}

export class SteamPresenceService {
  private readonly detectFn: (hiddenAppIds: number[]) => Promise<SteamActivityDto | null>;
  private readonly getAccounts: () => SteamAccountTarget[];
  private readonly sendActivity: (
    accountKey: string,
    activity: RemoteActivity,
    wireVisibility: "friends_only" | "all_communities",
  ) => boolean | void;
  private readonly clearActivityFn: (accountKey: string) => void;
  private readonly setIntervalFn: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  private readonly clearIntervalFn: (id: ReturnType<typeof setInterval>) => void;
  private readonly nowIso: () => string;
  private readonly pollIntervalMs: number;

  private config: SteamPresenceConfig = {
    enabled: false,
    visibility: "friends_only",
    excludedServers: [],
    hiddenAppIds: [],
  };
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private pollEpoch = 0;
  private lastActivity: RemoteActivity | null = null;
  private activeSentAccounts = new Map<string, string>(); // accountKey -> signature

  constructor(deps: SteamPresenceDeps = {}) {
    this.detectFn =
      deps.detectFn ??
      (async (hiddenAppIds) =>
        invoke<SteamActivityDto | null>("steam_detect_activity", {
          hiddenAppIds: hiddenAppIds.length > 0 ? hiddenAppIds : null,
        }));
    this.getAccounts = deps.getAccounts ?? (() => []);
    this.sendActivity = deps.sendActivity ?? (() => {});
    this.clearActivityFn = deps.clearActivity ?? (() => {});
    this.setIntervalFn = deps.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
    this.clearIntervalFn = deps.clearIntervalFn ?? ((id) => clearInterval(id));
    this.nowIso = deps.nowIso ?? (() => new Date().toISOString());
    this.pollIntervalMs = deps.pollIntervalMs ?? STEAM_POLL_INTERVAL_MS;
  }

  getLastActivity(): RemoteActivity | null {
    return this.lastActivity ? { ...this.lastActivity } : null;
  }

  updateConfig(next: SteamPresenceConfig): void {
    const prevEnabled = this.config.enabled;
    const prevHidden = this.config.hiddenAppIds.join(",");
    const nextHidden = sanitizeHiddenAppIds(next.hiddenAppIds);
    const hiddenChanged = prevHidden !== nextHidden.join(",");

    this.config = {
      enabled: Boolean(next.enabled),
      visibility: next.visibility === "server" ? "server" : "friends_only",
      excludedServers: Array.isArray(next.excludedServers) ? [...next.excludedServers] : [],
      hiddenAppIds: nextHidden,
    };

    if (prevEnabled !== this.config.enabled || hiddenChanged) {
      this.pollEpoch += 1;
    }

    if (!this.config.enabled) {
      this.stopPolling();
      if (prevEnabled || this.lastActivity !== null || this.activeSentAccounts.size > 0) {
        this.clearAllSent();
      }
      return;
    }

    // If the currently active app_id is now hidden, clear immediately.
    let needsRepoll = hiddenChanged && this.timer !== null;
    if (this.lastActivity && this.config.hiddenAppIds.includes(this.lastActivity.app_id)) {
      this.lastActivity = null;
      this.syncBroadcast(null);
      needsRepoll = true;
    } else if (this.lastActivity) {
      // Re-sync existing activity if visibility/exclusion list changed while enabled.
      this.syncBroadcast(this.lastActivity);
    }

    if (this.timer === null) {
      void this.pollOnce();
      this.timer = this.setIntervalFn(() => {
        void this.pollOnce();
      }, this.pollIntervalMs);
    } else if (needsRepoll) {
      void this.pollOnce();
    }
  }

  private stopPolling(): void {
    if (this.timer !== null) {
      this.clearIntervalFn(this.timer);
      this.timer = null;
    }
  }

  private clearAllSent(): void {
    const keys = new Set<string>([
      ...this.activeSentAccounts.keys(),
      ...this.getAccounts().map((a) => a.accountKey),
    ]);
    for (const ak of keys) {
      if (this.activeSentAccounts.has(ak)) {
        this.clearActivityFn(ak);
      }
    }
    this.activeSentAccounts.clear();
    this.lastActivity = null;
  }

  private syncBroadcast(activity: RemoteActivity | null): void {
    const accounts = this.getAccounts();
    const wireVis = mapSteamVisibilityToWire(this.config.visibility);

    if (!activity) {
      for (const ak of [...this.activeSentAccounts.keys()]) {
        this.clearActivityFn(ak);
      }
      this.activeSentAccounts.clear();
      return;
    }

    const allowedKeys = new Set<string>();
    const sig = `${activity.app_id}|${activity.title}|${wireVis}`;

    for (const acc of accounts) {
      if (!acc.connected) continue;
      if (isServerExcluded(acc, this.config.excludedServers)) continue;
      allowedKeys.add(acc.accountKey);
      if (this.activeSentAccounts.get(acc.accountKey) !== sig) {
        const result = this.sendActivity(acc.accountKey, activity, wireVis);
        if (result !== false) {
          this.activeSentAccounts.set(acc.accountKey, sig);
        }
      }
    }

    for (const ak of [...this.activeSentAccounts.keys()]) {
      if (!allowedKeys.has(ak)) {
        this.clearActivityFn(ak);
        this.activeSentAccounts.delete(ak);
      }
    }
  }

  async pollOnce(): Promise<void> {
    if (!this.config.enabled || this.polling) return;
    this.polling = true;
    const epoch = this.pollEpoch;
    try {
      const detected = await this.detectFn(this.config.hiddenAppIds);
      if (!this.config.enabled || epoch !== this.pollEpoch) return;

      if (
        !detected ||
        !Number.isInteger(detected.app_id) ||
        detected.app_id <= 0 ||
        detected.app_id > 2_147_483_647
      ) {
        if (this.lastActivity !== null || this.activeSentAccounts.size > 0) {
          this.lastActivity = null;
          this.syncBroadcast(null);
        }
        return;
      }

      const cleanTitle = sanitizeSingleLineText(String(detected.title ?? "")).slice(0, 128);
      if (!cleanTitle) {
        if (this.lastActivity !== null || this.activeSentAccounts.size > 0) {
          this.lastActivity = null;
          this.syncBroadcast(null);
        }
        return;
      }

      if (this.config.hiddenAppIds.includes(detected.app_id)) {
        if (this.lastActivity !== null || this.activeSentAccounts.size > 0) {
          this.lastActivity = null;
          this.syncBroadcast(null);
        }
        return;
      }

      if (
        this.lastActivity &&
        this.lastActivity.app_id === detected.app_id &&
        this.lastActivity.title === cleanTitle
      ) {
        // Only send on change (still reconcile if a newly connected account appeared).
        this.syncBroadcast(this.lastActivity);
        return;
      }

      const nextAct: RemoteActivity = {
        app_id: detected.app_id,
        title: cleanTitle,
        started_at: this.nowIso(),
      };
      this.lastActivity = nextAct;
      this.syncBroadcast(nextAct);
    } catch {
      // Keep last state quiet on transient IPC errors.
    } finally {
      this.polling = false;
    }
  }

  dispose(): void {
    this.pollEpoch += 1;
    this.config.enabled = false;
    this.stopPolling();
    this.clearAllSent();
  }
}
