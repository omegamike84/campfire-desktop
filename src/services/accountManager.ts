import {
  b64Decode,
  b64Encode,
  CampfirePortableClient,
  PortableSpqrDoubleRatchet,
  respondPortablePqxdh,
  type PortablePrekeyLocalState,
  type PqxdhInitMetadata,
  PortableTofuMismatchError,
  PortableTofuPinStore,
  utf8Decode,
  utf8Encode,
  type Channel,
  type DecryptedMessage,
  type DmThread,
  type FriendEntry,
  type PresenceStatus,
  type ReadState,
  type WsLike,
} from "@campfire/sdk/browser";
import {
  createTauriCryptoProvider,
  createTauriFetch,
  createTauriMlkemProvider,
  createTauriWsFactory,
  registerAllowedOrigin,
  setServerCaPem,
} from "../sdk/tauriAdapters.ts";
import { computeShouldSendDeniableDm } from "./deniablePolicy.ts";
import { isValidIsoTimestamp, sanitizeSingleLineText, sanitizeUntrustedText } from "../utils/chatFormat.ts";
import {
  makeAccountKey,
  storeDeleteAccount,
  storeListAccounts,
  storePruneChannels,
  storeUpsertAccount,
  storeUpsertChannelCek,
  storeUpsertDmRatchet,
  storeUpsertMessages,
  storeUpsertTreekemState,
  TauriPinStorage,
} from "../sdk/storeClient.ts";
import type { CachedMessage, ConnectionState, PersistedAccountPayload, RemoteActivity } from "../types.ts";

export interface VideoChannelOccupant {
  userId: string;
  name: string;
}

export interface AccountRuntimeState {
  accountKey: string;
  payload: PersistedAccountPayload;
  enabled: boolean;
  connection: ConnectionState;
  lastError: string | null;
  effectivePresence: PresenceStatus;
  client: CampfirePortableClient;
  friends: FriendEntry[];
  dms: DmThread[];
  channels: Channel[];
  channelOccupants: Map<string, VideoChannelOccupant[]>;
  readStates: Map<string, ReadState>;
  dmRatchets: Map<string, PortableSpqrDoubleRatchet>;
  missingHistoricalKeysNotice: boolean;
  capabilities: string[];
  role: string;
}

export type ManagerEvent =
  | { type: "accounts_changed" }
  | { type: "session_ready"; accountKey: string; isReconnect: boolean }
  | { type: "cek_updated"; accountKey: string; channelId: string }
  | { type: "bot_commands_updated"; accountKey: string; channelId: string }
  | { type: "message"; accountKey: string; channelId: string; message: DecryptedMessage; cached: CachedMessage; raw: Record<string, any> }
  | { type: "message_deleted"; accountKey: string; channelId: string; messageId: string }
  | { type: "presence_change"; accountKey: string; userId: string; username: string; previous: string | null; next: string | null }
  | { type: "activity_updated"; accountKey: string; userId: string; activity: RemoteActivity | null }
  | { type: "friend_request"; accountKey: string; fromHandle: string }
  | { type: "dm_call"; accountKey: string; payload: Record<string, any> }
  | { type: "p2p_signal"; accountKey: string; payload: Record<string, any> }
  | { type: "avatar_updated"; accountKey: string; userId: string; sha256: string | null }
  | { type: "emoji_updated"; accountKey: string; action: string; shortcode: string }
  | { type: "key_changed"; accountKey: string; userId: string; deviceId?: string; peerName: string; detail: string; oldFp: string; newFp: string };

export function isHttpStatus(err: unknown, code: number): boolean {
  if (!err || typeof err !== "object") {
    return String(err).includes(`HTTP ${code}`) || String(err).includes(`status ${code}`);
  }
  const status = (err as { status?: unknown; statusCode?: unknown }).status ?? (err as { statusCode?: unknown }).statusCode;
  if (Number(status) === code) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes(`(${code})`) || msg.includes(`HTTP ${code}`) || msg.includes(`status ${code}`) || msg.includes(` ${code}:`);
}

const REFRESH_INTERVAL_MS = 10 * 60 * 1000; // proactive JWT refresh every 10 min

function jwtExpMs(token?: string): number | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json = JSON.parse(atob(padded)) as { exp?: number };
    return typeof json.exp === "number" ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

export class AccountManager {
  readonly crypto = createTauriCryptoProvider();
  readonly mlkem = createTauriMlkemProvider();
  readonly fetchImpl = createTauriFetch();
  readonly wsFactory = createTauriWsFactory();
  readonly pinStorage = new TauriPinStorage();
  readonly tofuStore = new PortableTofuPinStore(this.crypto, this.pinStorage);

  private accounts = new Map<string, AccountRuntimeState>();
  private originTofuStores = new Map<string, PortableTofuPinStore>();
  private activeConversation: { accountKey: string; channelId: string } | null = null;
  private wsMap = new Map<string, WsLike>();
  private reconnectTimers = new Map<string, number>();
  private reconnectAttempts = new Map<string, number>();
  private connectedOnce = new Set<string>();
  private refreshTimers = new Map<string, number>();
  private lastWsFrameAt = new Map<string, number>();
  private wakeProbeTimers = new Map<string, number>();
  private inflightStarts = new Map<string, Promise<void>>();
  private sessionGenerations = new Map<string, number>();
  private lifecycleAttached = false;
  private pingTimer: number | null = null;
  private listeners = new Set<(ev: ManagerEvent) => void>();
  private globalPresence: PresenceStatus = "online";
  private syncGlobalPresence = true;
  private disposed = false;

  private clearReconnectTimer(accountKey: string): void {
    const prev = this.reconnectTimers.get(accountKey);
    if (prev !== undefined) {
      window.clearTimeout(prev);
      this.reconnectTimers.delete(accountKey);
    }
  }

  private clearWakeProbeTimer(accountKey: string): void {
    const prev = this.wakeProbeTimers.get(accountKey);
    if (prev !== undefined) {
      window.clearTimeout(prev);
      this.wakeProbeTimers.delete(accountKey);
    }
  }

  private probeConnectedSocket(accountKey: string): void {
    const acc = this.accounts.get(accountKey);
    if (!acc || !acc.enabled || acc.connection !== "connected" || this.disposed) return;
    if (this.wakeProbeTimers.has(accountKey)) return;

    const probeStartedAt = Date.now();
    try {
      acc.client.sendWsPing();
    } catch {
      this.forceReconnectDeadSocket(accountKey);
      return;
    }

    const timer = window.setTimeout(() => {
      this.wakeProbeTimers.delete(accountKey);
      const cur = this.accounts.get(accountKey);
      if (!cur || !cur.enabled || cur.connection !== "connected" || this.disposed) return;
      if ((this.lastWsFrameAt.get(accountKey) ?? 0) < probeStartedAt) {
        this.forceReconnectDeadSocket(accountKey);
      }
    }, 5_000);
    this.wakeProbeTimers.set(accountKey, timer);
  }

  private readonly handleNetworkOrResume = (): void => {
    if (this.disposed) return;
    for (const [accountKey, acc] of this.accounts.entries()) {
      if (!acc.enabled || acc.connection === "auth_required") continue;
      if (acc.connection === "reconnecting") {
        if (this.inflightStarts.has(accountKey)) continue;
        this.clearReconnectTimer(accountKey);
        void this.startAccountSession(accountKey);
        continue;
      }
      if (acc.connection === "connected") {
        this.probeConnectedSocket(accountKey);
      }
    }
  };

  private readonly handleVisibilityChange = (): void => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      this.handleNetworkOrResume();
    }
  };

  private attachLifecycleListeners(): void {
    if (this.lifecycleAttached) return;
    this.lifecycleAttached = true;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", this.handleNetworkOrResume);
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }
  }

  private detachLifecycleListeners(): void {
    if (!this.lifecycleAttached) return;
    this.lifecycleAttached = false;
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("online", this.handleNetworkOrResume);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
  }

  private forceReconnectDeadSocket(accountKey: string): void {
    const acc = this.accounts.get(accountKey);
    if (!acc || !acc.enabled || this.disposed || acc.connection === "auth_required") return;
    this.clearWakeProbeTimer(accountKey);
    const ws = this.wsMap.get(accountKey);
    if (ws) {
      this.wsMap.delete(accountKey);
      try {
        ws.close(1006, "pong_timeout");
      } catch {
        // ignore close errors; socket already removed from wsMap
      }
    }
    acc.connection = "reconnecting";
    this.emit({ type: "accounts_changed" });
    this.scheduleReconnect(accountKey);
  }

  onEvent(listener: (ev: ManagerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(ev: ManagerEvent): void {
    for (const fn of this.listeners) {
      fn(ev);
    }
  }

  getAccounts(): AccountRuntimeState[] {
    return [...this.accounts.values()];
  }

  getAccount(accountKey: string): AccountRuntimeState | undefined {
    return this.accounts.get(accountKey);
  }

  getTotalUnreadCount(): number {
    let total = 0;
    for (const acc of this.accounts.values()) {
      for (const dm of acc.dms) {
        if (!dm.muted) total += dm.unread_count || 0;
      }
      for (const rs of acc.readStates.values()) {
        if (!rs.muted) total += rs.unread_count || 0;
      }
    }
    return total;
  }

  setActiveConversation(ref: { accountKey: string; channelId: string } | null): void {
    this.activeConversation = ref ? { accountKey: ref.accountKey, channelId: ref.channelId } : null;
  }

  getOriginTofuStore(serverUrl: string): PortableTofuPinStore {
    const norm = serverUrl.trim().replace(/\/+$/, "").toLowerCase();
    let store = this.originTofuStores.get(norm);
    if (!store) {
      store = new PortableTofuPinStore(
        this.crypto,
        this.pinStorage.createOriginScopedPinStorage(norm),
      );
      this.originTofuStores.set(norm, store);
    }
    return store;
  }

  private isConversationFocused(accountKey: string, channelId: string): boolean {
    if (!this.activeConversation) return false;
    if (
      this.activeConversation.accountKey !== accountKey ||
      this.activeConversation.channelId !== channelId
    ) {
      return false;
    }
    if (typeof document !== "undefined" && typeof document.hasFocus === "function") {
      return document.hasFocus() && !document.hidden;
    }
    return true;
  }

  async initialize(globalPresence: PresenceStatus, syncGlobalPresence: boolean): Promise<void> {
    this.disposed = false;
    this.globalPresence = globalPresence;
    this.syncGlobalPresence = syncGlobalPresence;
    await this.tofuStore.ensureLoaded();

    const rows = await storeListAccounts();
    for (const row of rows) {
      await registerAllowedOrigin(row.payload.server_url).catch(() => {});
      if (row.payload.ca_pem) {
        await setServerCaPem(row.payload.server_url, row.payload.ca_pem);
      }
      const { client, dmRatchets } = this.buildClient(row.payload);
      const state: AccountRuntimeState = {
        accountKey: row.accountKey,
        payload: row.payload,
        enabled: row.enabled,
        connection: row.enabled ? "connecting" : "offline",
        lastError: null,
        effectivePresence: syncGlobalPresence
          ? globalPresence
          : (row.payload.presence_override ?? globalPresence),
        client,
        friends: [],
        dms: [],
        channels: [],
        channelOccupants: new Map(),
        readStates: new Map(),
        dmRatchets,
        missingHistoricalKeysNotice: false,
        capabilities: [],
        role: "member",
      };
      this.accounts.set(row.accountKey, state);
      if (row.enabled) {
        void this.startAccountSession(row.accountKey);
      }
    }
    this.startPingLoop();
    this.emit({ type: "accounts_changed" });
  }

  private restoreDmRatchets(
    client: CampfirePortableClient,
    rawStates?: Record<string, Record<string, any>>,
  ): Map<string, PortableSpqrDoubleRatchet> {
    const dmRatchets = new Map<string, PortableSpqrDoubleRatchet>();
    if (rawStates && typeof rawStates === "object") {
      for (const [channelId, rawState] of Object.entries(rawStates)) {
        if (!rawState || typeof rawState !== "object") continue;
        try {
          const normCid = channelId.trim().toLowerCase();
          const ratchet = PortableSpqrDoubleRatchet.fromState(rawState, this.mlkem);
          dmRatchets.set(normCid, ratchet);
          client.setDmRatchet(normCid, ratchet);
        } catch (err) {
          console.warn("[CampfireDesktop] Failed to restore DM ratchet state:", channelId, err);
        }
      }
    }
    return dmRatchets;
  }

  private buildClient(payload: PersistedAccountPayload): {
    client: CampfirePortableClient;
    dmRatchets: Map<string, PortableSpqrDoubleRatchet>;
  } {
    const scopedTofu = this.getOriginTofuStore(payload.server_url);
    const client = new CampfirePortableClient(payload.server_url, {
      cryptoProvider: this.crypto,
      fetchImpl: this.fetchImpl,
      wsFactory: this.wsFactory,
      pinStorage: this.pinStorage.createOriginScopedPinStorage(payload.server_url),
      tofuStore: scopedTofu,
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token,
      deviceId: payload.device_id,
      userId: payload.user_id,
      sigKeypair: {
        publicKey: b64Decode(payload.ik_sig_pub_b64),
        privateKey: b64Decode(payload.ik_sig_priv_b64),
      },
      kemKeypair: {
        publicKey: b64Decode(payload.dk_kem_pub_b64),
        privateKey: b64Decode(payload.dk_kem_priv_b64),
      },
    });
    if (payload.cek_keyring && Object.keys(payload.cek_keyring).length > 0) {
      client.importKeyring(payload.cek_keyring);
    }
    if (payload.treekem_states && Object.keys(payload.treekem_states).length > 0) {
      client.importTreekemStates(payload.treekem_states);
    }
    const dmRatchets = this.restoreDmRatchets(client, payload.dm_ratchet_states);
    client.setPqxdhResponder(async (channelId, pqxdhInit) => {
      const accKey = makeAccountKey(payload.server_url, payload.username);
      const liveAcc = this.accounts.get(accKey);
      const pkState = (liveAcc?.payload.prekey_state ?? payload.prekey_state) as
        | PortablePrekeyLocalState
        | undefined;
      if (!pkState || !pkState.spk_x25519_priv_b64 || !pkState.spk_mlkem_priv_b64) {
        return null;
      }
      const { ratchet, consumedOpkId } = await respondPortablePqxdh({
        dmId: channelId,
        localPrekeyState: pkState,
        pqxdhInit: pqxdhInit as PqxdhInitMetadata,
        mlkem: this.mlkem,
      });
      const normCid = channelId.trim().toLowerCase();
      (liveAcc?.dmRatchets ?? dmRatchets).set(normCid, ratchet);
      // Persist deleted OPK & new responder ratchet immediately so replays cannot succeed.
      void this.persistAccount(accKey).catch(() => {});
      if (consumedOpkId !== null) {
        void this.replenishPrekeysIfLow(accKey).catch(() => {});
      }
      return ratchet;
    });
    return { client, dmRatchets };
  }

  private exportDmRatchetStates(acc: AccountRuntimeState): Record<string, Record<string, any>> {
    const out: Record<string, Record<string, any>> = {};
    for (const [cid, ratchet] of acc.dmRatchets.entries()) {
      out[cid] = ratchet.exportState();
    }
    return out;
  }

  createTemporaryClient(serverUrl: string): CampfirePortableClient {
    const scopedTofu = this.getOriginTofuStore(serverUrl);
    return new CampfirePortableClient(serverUrl, {
      cryptoProvider: this.crypto,
      fetchImpl: this.fetchImpl,
      wsFactory: this.wsFactory,
      pinStorage: this.pinStorage.createOriginScopedPinStorage(serverUrl),
      tofuStore: scopedTofu,
    });
  }

  async addAndConnectAccount(
    payload: PersistedAccountPayload,
    client: CampfirePortableClient,
    options: { missingHistoricalKeys?: boolean } = {},
  ): Promise<AccountRuntimeState> {
    const accountKey = makeAccountKey(payload.server_url, payload.username);
    const merged: PersistedAccountPayload = {
      ...payload,
      access_token: client.getAccessToken(),
      refresh_token: client.getRefreshToken(),
      cek_keyring: client.exportKeyring(),
    };
    await registerAllowedOrigin(merged.server_url);
    await storeUpsertAccount(accountKey, merged.server_url, merged.username, true, merged);
    this.stopAccountTimersAndWs(accountKey);

    const dmRatchets = this.restoreDmRatchets(client, merged.dm_ratchet_states);
    const state: AccountRuntimeState = {
      accountKey,
      payload: merged,
      enabled: true,
      connection: "connecting",
      lastError: null,
      effectivePresence: this.syncGlobalPresence
        ? this.globalPresence
        : (merged.presence_override ?? this.globalPresence),
      client,
      friends: [],
      dms: [],
      channels: [],
      channelOccupants: new Map(),
      readStates: new Map(),
      dmRatchets,
      missingHistoricalKeysNotice: Boolean(options.missingHistoricalKeys),
      capabilities: [],
      role: "member",
    };
    this.accounts.set(accountKey, state);
    this.emit({ type: "accounts_changed" });
    void this.startAccountSession(accountKey);
    return state;
  }

  async removeAccount(accountKey: string, options: { skipLogout?: boolean } = {}): Promise<void> {
    const acc = this.accounts.get(accountKey);
    this.stopAccountTimersAndWs(accountKey);
    if (acc && !options.skipLogout) {
      try {
        await acc.client.logout(false);
      } catch {
        // best-effort logout
      }
    }
    if (acc) {
      for (const r of acc.dmRatchets.values()) {
        try {
          (r as { wipe?: () => void }).wipe?.();
        } catch {
          // ignore
        }
      }
      acc.dmRatchets.clear();
      const handlesToRelease: string[] = [];
      if (acc.payload.ik_sig_priv_b64) handlesToRelease.push(acc.payload.ik_sig_priv_b64);
      if (acc.payload.dk_kem_priv_b64) handlesToRelease.push(acc.payload.dk_kem_priv_b64);
      if (acc.payload.cek_keyring && typeof acc.payload.cek_keyring === "object") {
        for (const h of Object.values(acc.payload.cek_keyring)) {
          if (typeof h === "string" && h) handlesToRelease.push(h);
        }
      }
      try {
        acc.client.zeroizeSecrets?.();
      } catch {
        // ignore
      }
      if (handlesToRelease.length > 0 && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
        void import("../sdk/tauriAdapters.ts")
          .then((m) => m.pqcReleaseKeyHandles?.(handlesToRelease))
          .catch(() => {});
      }
    }
    this.accounts.delete(accountKey);
    this.persistQueues.delete(accountKey);
    await storeDeleteAccount(accountKey);
    this.emit({ type: "accounts_changed" });
  }

  async setAccountEnabled(accountKey: string, enabled: boolean): Promise<void> {
    const acc = this.accounts.get(accountKey);
    if (!acc) return;
    acc.enabled = enabled;
    await storeUpsertAccount(accountKey, acc.payload.server_url, acc.payload.username, enabled, acc.payload);
    if (enabled) {
      void this.startAccountSession(accountKey);
    } else {
      this.stopAccountTimersAndWs(accountKey);
      acc.connection = "offline";
    }
    this.emit({ type: "accounts_changed" });
  }

  async persistAccount(accountKey: string): Promise<void> {
    return this.enqueueSerial(this.persistQueues, accountKey, async () => {
      const acc = this.accounts.get(accountKey);
      if (!acc) return;
      acc.payload.access_token = acc.client.getAccessToken();
      acc.payload.refresh_token = acc.client.getRefreshToken();
      acc.payload.cek_keyring = acc.client.exportKeyring();
      acc.payload.dm_ratchet_states = this.exportDmRatchetStates(acc);
      acc.payload.treekem_states = acc.client.exportTreekemStates();
      await storeUpsertAccount(
        accountKey,
        acc.payload.server_url,
        acc.payload.username,
        acc.enabled,
        acc.payload,
      );
    });
  }

  /** Persist only base account metadata (tokens, presence, pins, prekeys, device labels) without touching granular crypto rows. */
  async persistAccountMetadata(accountKey: string): Promise<void> {
    return this.enqueueSerial(this.persistQueues, accountKey, async () => {
      const acc = this.accounts.get(accountKey);
      if (!acc) return;
      acc.payload.access_token = acc.client.getAccessToken();
      acc.payload.refresh_token = acc.client.getRefreshToken();
      await storeUpsertAccount(
        accountKey,
        acc.payload.server_url,
        acc.payload.username,
        acc.enabled,
        acc.payload,
        true,
      );
    });
  }

  /** Incrementally persist a single mutated DM SPQR ratchet state row (O(1) write). */
  async persistDmRatchet(accountKey: string, channelId: string): Promise<void> {
    const normCid = channelId.trim().toLowerCase();
    return this.enqueueSerial(this.persistQueues, `${accountKey}:dm:${normCid}`, async () => {
      const acc = this.accounts.get(accountKey);
      if (!acc) return;
      const ratchet = acc.dmRatchets.get(normCid);
      if (!ratchet) return;
      const state = ratchet.exportState();
      if (!acc.payload.dm_ratchet_states) acc.payload.dm_ratchet_states = {};
      acc.payload.dm_ratchet_states[normCid] = state;
      await storeUpsertDmRatchet(accountKey, normCid, state);
    });
  }

  /** Incrementally persist all cached CEK epochs for a single channel. */
  async persistChannelCek(accountKey: string, channelId: string): Promise<void> {
    const normCid = channelId.trim().toLowerCase();
    return this.enqueueSerial(this.persistQueues, `${accountKey}:cek:${normCid}`, async () => {
      const acc = this.accounts.get(accountKey);
      if (!acc) return;
      const keyring = acc.client.exportKeyring();
      const prefix = `${normCid}:`;
      for (const [k, cekB64] of Object.entries(keyring)) {
        if (!k.toLowerCase().startsWith(prefix)) continue;
        const epStr = k.slice(prefix.length);
        const epoch = Number.parseInt(epStr, 10);
        if (Number.isFinite(epoch) && epoch > 0 && cekB64) {
          acc.payload.cek_keyring[k] = cekB64;
          await storeUpsertChannelCek(accountKey, normCid, epoch, cekB64);
        }
      }
    });
  }

  /** Incrementally persist a single channel's TreeKEM state row. */
  async persistTreekemState(accountKey: string, channelId: string): Promise<void> {
    const normCid = channelId.trim().toLowerCase();
    return this.enqueueSerial(this.persistQueues, `${accountKey}:tk:${normCid}`, async () => {
      const acc = this.accounts.get(accountKey);
      if (!acc) return;
      const all = acc.client.exportTreekemStates();
      const state = all[normCid] ?? all[channelId];
      if (!state) return;
      if (!acc.payload.treekem_states) acc.payload.treekem_states = {};
      acc.payload.treekem_states[normCid] = state;
      await storeUpsertTreekemState(accountKey, normCid, state);
    });
  }

  private startPingLoop(): void {
    this.attachLifecycleListeners();
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    this.pingTimer = window.setInterval(() => {
      const now = Date.now();
      for (const [accountKey, acc] of this.accounts.entries()) {
        if (acc.connection !== "connected") continue;
        const last = this.lastWsFrameAt.get(accountKey) ?? 0;
        if (last > 0 && now - last > 65_000) {
          this.probeConnectedSocket(accountKey);
          continue;
        }
        try {
          acc.client.sendWsPing();
        } catch {
          this.forceReconnectDeadSocket(accountKey);
        }
      }
    }, 30_000);
  }

  private stopAccountTimersAndWs(accountKey: string): void {
    this.sessionGenerations.set(accountKey, (this.sessionGenerations.get(accountKey) ?? 0) + 1);
    this.inflightStarts.delete(accountKey);
    this.clearReconnectTimer(accountKey);
    const rft = this.refreshTimers.get(accountKey);
    if (rft !== undefined) {
      window.clearTimeout(rft);
      this.refreshTimers.delete(accountKey);
    }
    this.clearWakeProbeTimer(accountKey);
    this.lastWsFrameAt.delete(accountKey);
    const ws = this.wsMap.get(accountKey);
    if (ws) {
      this.wsMap.delete(accountKey);
      try {
        ws.close(1000, "disconnect");
      } catch {
        // ignore
      }
    }
  }

  async startAccountSession(accountKey: string): Promise<void> {
    const existingStart = this.inflightStarts.get(accountKey);
    if (existingStart) return existingStart;

    const acc = this.accounts.get(accountKey);
    if (!acc || !acc.enabled || this.disposed) return;

    this.clearReconnectTimer(accountKey);
    this.clearWakeProbeTimer(accountKey);
    const gen = this.sessionGenerations.get(accountKey) ?? 0;
    const isStale = () =>
      this.disposed ||
      !acc.enabled ||
      this.accounts.get(accountKey) !== acc ||
      (this.sessionGenerations.get(accountKey) ?? 0) !== gen;

    acc.connection = this.reconnectAttempts.get(accountKey) ? "reconnecting" : "connecting";
    this.emit({ type: "accounts_changed" });

    const work = (async () => {
      try {
        const exp = jwtExpMs(acc.client.getAccessToken());
        if (!acc.client.getAccessToken() || (exp !== null && exp - Date.now() < 60_000)) {
          if (!acc.client.getRefreshToken()) {
            if (isStale()) return;
            acc.connection = "auth_required";
            acc.lastError = "Session expired — please sign in again";
            this.emit({ type: "accounts_changed" });
            return;
          }
          await acc.client.refreshSession();
          if (isStale()) return;
          await this.persistAccountMetadata(accountKey);
          if (isStale()) return;
        }

        const info = await acc.client.getInfo(true);
        if (isStale()) return;
        acc.payload.server_name = info.community_name || acc.payload.server_name;
        acc.payload.home_domain = info.home_domain || acc.payload.home_domain;
        acc.payload.server_sig_fingerprint = info.server_sig_fingerprint_sha384;
        acc.capabilities = Array.isArray(info.capabilities) ? [...info.capabilities] : [];

        if (acc.payload.pinned_community_root && !acc.client.getPinnedCommunityRoot()) {
          await acc.client.pinCommunityRoot(acc.payload.pinned_community_root).catch(() => {});
          if (isStale()) return;
        }
        if (!acc.client.getPinnedCommunityRoot()) {
          try {
            const root = await acc.client.getCommunityRoot();
            if (isStale()) return;
            if (root && typeof root === "object") {
              const pinned = await acc.client.pinCommunityRoot(root);
              if (isStale()) return;
              acc.payload.pinned_community_root = {
                ...root,
                monotonic_seq: pinned.monotonic_seq,
              };
              await this.persistAccountMetadata(accountKey);
              if (isStale()) return;
            }
          } catch {
            // Server may not have steward quorum configured yet.
          }
        }

        await this.refreshDirectoryState(accountKey, { deferCekUnwrap: true });
        if (isStale()) return;
        this.openWebSocket(accountKey);
        this.scheduleProactiveRefresh(accountKey);
        void this.backgroundUnwrapAndHydrate(accountKey);
        void this.replenishPrekeysIfLow(accountKey);
      } catch (err) {
        if (isStale()) return;
        const msg = String(err);
        if (isHttpStatus(err, 401) || msg.includes("401") || msg.toLowerCase().includes("unauthorized")) {
          acc.connection = "auth_required";
          acc.lastError = "Authentication rejected — re-sign in required";
        } else {
          acc.connection = "reconnecting";
          acc.lastError = msg;
          this.scheduleReconnect(accountKey);
        }
        this.emit({ type: "accounts_changed" });
      }
    })();

    this.inflightStarts.set(accountKey, work);
    try {
      await work;
    } finally {
      if (this.inflightStarts.get(accountKey) === work) {
        this.inflightStarts.delete(accountKey);
      }
    }
  }

  private async decryptGroupDmNames(acc: AccountRuntimeState): Promise<boolean> {
    let changed = false;
    for (const dm of acc.dms) {
      if (!dm.is_group || !dm.name_ciphertext_b64 || !dm.name_nonce_b64) continue;
      const cek =
        acc.client.getChannelCek(dm.channel_id, dm.current_key_epoch) ??
        acc.client.getLatestChannelCek(dm.channel_id)?.cek;
      if (!cek) continue;
      try {
        const plainBytes = await acc.client.crypto.aeadDecrypt(
          cek,
          b64Decode(dm.name_nonce_b64),
          b64Decode(dm.name_ciphertext_b64),
          utf8Encode(`campfire-dm-name-v1|${dm.dm_id}`),
        );
        const name = sanitizeUntrustedText(utf8Decode(plainBytes)).trim();
        if (name && dm.peer_display_name !== name) {
          dm.peer_display_name = name;
          changed = true;
        }
      } catch {
        // Keep existing fallback label if key/epoch does not match.
      }
    }
    return changed;
  }

  async ensureChannelCek(
    accountKey: string,
    channelId: string,
    options: { isDm?: boolean; forceRefresh?: boolean } = {},
  ): Promise<{ epoch: number; cek: Uint8Array }> {
    const acc = this.accounts.get(accountKey);
    if (!acc) throw new Error("Account disconnected");

    let dm = acc.dms.find((d) => d.channel_id === channelId);
    let ch = acc.channels.find((c) => c.id === channelId);
    let isDm = options.isDm ?? Boolean(dm);
    let knownEpoch = Math.max(1, Number(dm?.current_key_epoch ?? ch?.current_key_epoch ?? 1));

    if (!options.forceRefresh) {
      const cached = acc.client.getLatestChannelCek(channelId);
      if (cached && cached.epoch >= knownEpoch) {
        return cached;
      }
    }

    const initialKnownEpoch = knownEpoch;
    let initialFetchOk = false;
    const beforeEpoch = acc.client.getLatestChannelCek(channelId)?.epoch ?? 0;
    try {
      await acc.client.fetchAndUnwrapEnvelopes(channelId, 1);
      initialFetchOk = true;
    } catch (err) {
      if (isHttpStatus(err, 401)) throw err;
    }

    let latest = acc.client.getLatestChannelCek(channelId);
    if (latest && latest.epoch >= knownEpoch && (!options.forceRefresh || latest.epoch > beforeEpoch)) {
      await this.persistChannelCek(accountKey, channelId);
      this.emit({ type: "cek_updated", accountKey, channelId });
      return latest;
    }

    // Refresh authoritative channel/DM metadata from server to get current_key_epoch.
    if (isDm) {
      acc.dms = await acc.client.listDms().catch(() => acc.dms);
      dm = acc.dms.find((d) => d.channel_id === channelId);
    } else {
      acc.channels = await acc.client.listChannels().catch(() => acc.channels);
      this.hydrateChannelOccupants(acc, acc.channels);
      ch = acc.channels.find((c) => c.id === channelId);
      if (!ch) {
        acc.dms = await acc.client.listDms().catch(() => acc.dms);
        dm = acc.dms.find((d) => d.channel_id === channelId);
        if (dm) isDm = true;
      }
    }
    const serverEpoch = Math.max(1, Number(dm?.current_key_epoch ?? ch?.current_key_epoch ?? knownEpoch));
    knownEpoch = serverEpoch;

    latest = acc.client.getLatestChannelCek(channelId);
    if (latest && latest.epoch >= serverEpoch && (!options.forceRefresh || latest.epoch > beforeEpoch)) {
      await this.persistChannelCek(accountKey, channelId);
      this.emit({ type: "cek_updated", accountKey, channelId });
      return latest;
    }

    if (serverEpoch > (latest?.epoch ?? 0) && (!initialFetchOk || serverEpoch > initialKnownEpoch)) {
      try {
        await acc.client.fetchAndUnwrapEnvelopes(channelId, 1);
      } catch (err) {
        if (isHttpStatus(err, 401)) throw err;
      }
      latest = acc.client.getLatestChannelCek(channelId);
      if (latest && latest.epoch >= serverEpoch && (!options.forceRefresh || latest.epoch > beforeEpoch)) {
        await this.persistChannelCek(accountKey, channelId);
        this.emit({ type: "cek_updated", accountKey, channelId });
        return latest;
      }
    }

    const noKeyMsg =
      "This device does not have the encryption key for this channel yet. Open Campfire on an existing device or ask a channel admin to share or rotate keys.";

    const setLocalEpoch = (ep: number) => {
      const mDm = acc.dms.find((d) => d.channel_id === channelId);
      if (mDm && ep > mDm.current_key_epoch) mDm.current_key_epoch = ep;
      const mCh = acc.channels.find((c) => c.id === channelId);
      if (mCh && ep > mCh.current_key_epoch) mCh.current_key_epoch = ep;
    };

    // Attempt to bootstrap epoch 1 if server has no epoch metadata yet.
    if (serverEpoch <= 1 && !acc.client.getLatestChannelCek(channelId)) {
      try {
        await acc.client.createEpoch(channelId, 1, "initial");
        const cek = await acc.client.wrapAndUploadCek(channelId, 1, { isDm });
        setLocalEpoch(1);
        await this.persistChannelCek(accountKey, channelId);
        this.emit({ type: "cek_updated", accountKey, channelId });
        this.emit({ type: "accounts_changed" });
        return { epoch: 1, cek };
      } catch (err) {
        if (isHttpStatus(err, 403)) {
          throw new Error(noKeyMsg);
        }
        if (isHttpStatus(err, 409)) {
          await acc.client.fetchAndUnwrapEnvelopes(channelId, 1).catch(() => 0);
          const got = acc.client.getLatestChannelCek(channelId);
          if (got && got.epoch >= 1) {
            await this.persistChannelCek(accountKey, channelId);
            this.emit({ type: "cek_updated", accountKey, channelId });
            return got;
          }
        } else {
          throw err;
        }
      }
    }

    // Advance monotonically to next epoch (e.g. new device on DM/Group DM or staff on text channel).
    const nextEpoch = Math.max(serverEpoch, acc.client.getLatestChannelCek(channelId)?.epoch ?? 0) + 1;
    try {
      await acc.client.createEpoch(channelId, nextEpoch, "new_device");
      const cek = await acc.client.wrapAndUploadCek(channelId, nextEpoch, { isDm });
      setLocalEpoch(nextEpoch);
      await this.persistChannelCek(accountKey, channelId);
      this.emit({ type: "cek_updated", accountKey, channelId });
      this.emit({ type: "accounts_changed" });
      return { epoch: nextEpoch, cek };
    } catch (err) {
      if (isHttpStatus(err, 403)) {
        throw new Error(noKeyMsg);
      }
      if (isHttpStatus(err, 409)) {
        await acc.client.fetchAndUnwrapEnvelopes(channelId, 1).catch(() => 0);
        const got = acc.client.getLatestChannelCek(channelId);
        if (got) {
          await this.persistChannelCek(accountKey, channelId);
          this.emit({ type: "cek_updated", accountKey, channelId });
          return got;
        }
      }
      throw err;
    }
  }

  private async backgroundUnwrapAndHydrate(accountKey: string): Promise<void> {
    const acc = this.accounts.get(accountKey);
    if (!acc || !acc.enabled || this.disposed) return;

    const pending: Array<{ cid: string; sinceEpoch: number }> = [];
    for (const dm of acc.dms) {
      const expected = Math.max(1, Number(dm.current_key_epoch || 1));
      const latest = acc.client.getLatestChannelCek(dm.channel_id);
      if (!latest || latest.epoch < expected) {
        pending.push({ cid: dm.channel_id, sinceEpoch: latest ? latest.epoch + 1 : 1 });
      }
    }
    for (const ch of acc.channels) {
      if (ch.type !== "text" && ch.type !== "video" && ch.type !== "campfire") continue;
      const expected = Math.max(1, Number(ch.current_key_epoch || 1));
      const latest = acc.client.getLatestChannelCek(ch.id);
      if (!latest || latest.epoch < expected) {
        pending.push({ cid: ch.id, sinceEpoch: latest ? latest.epoch + 1 : 1 });
      }
    }

    const updatedChannelIds: string[] = [];
    const CONCURRENCY = 4;
    for (let i = 0; i < pending.length; i += CONCURRENCY) {
      if (this.disposed || !acc.enabled) return;
      const batch = pending.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        batch.map((item) => acc.client.fetchAndUnwrapEnvelopes(item.cid, item.sinceEpoch).catch(() => 0)),
      );
      results.forEach((n, idx) => {
        if (n > 0) updatedChannelIds.push(batch[idx].cid);
      });
    }

    const renamed = await this.decryptGroupDmNames(acc);
    if (updatedChannelIds.length > 0) {
      for (const cid of updatedChannelIds) {
        await this.persistChannelCek(accountKey, cid);
        this.emit({ type: "cek_updated", accountKey, channelId: cid });
      }
    }
    if (updatedChannelIds.length > 0 || renamed) {
      this.emit({ type: "accounts_changed" });
    }
  }

  private inflightRatchets = new Map<string, Promise<boolean>>();
  private inflightPrekeyReplenish = new Map<string, Promise<void>>();
  private persistQueues = new Map<string, Promise<void>>();
  private wsConvQueues = new Map<string, Promise<void>>();

  private enqueueSerial(map: Map<string, Promise<void>>, key: string, task: () => Promise<void>): Promise<void> {
    const prev = map.get(key) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(task);
    map.set(key, run);
    void run.finally(() => {
      if (map.get(key) === run) map.delete(key);
    });
    return run;
  }

  async replenishPrekeysIfLow(accountKey: string): Promise<void> {
    const existingPromise = this.inflightPrekeyReplenish.get(accountKey);
    if (existingPromise) return existingPromise;
    const work = (async () => {
      const acc = this.accounts.get(accountKey);
      if (!acc || !acc.enabled || this.disposed) return;
      try {
        const countResp = await acc.client.getPrekeyCount();
        const opkCount = Number(
          countResp.opk_remaining ?? countResp.one_time_prekey_count ?? countResp.opk_count ?? countResp.count ?? 0,
        );
        const hasSpk = Boolean(countResp.has_signed_prekey ?? countResp.signed_prekey_id);
        if (hasSpk && opkCount >= 20) return;
        const existing = acc.payload.prekey_state as
          | {
              signed_prekey_id?: number;
              next_opk_id?: number;
              spk_x25519_priv_b64?: string;
              spk_mlkem_priv_b64?: string;
              one_time_prekeys?: Record<string, unknown>;
            }
          | undefined;
        const signedPrekeyId = hasSpk && existing?.signed_prekey_id
          ? existing.signed_prekey_id
          : (Number(existing?.signed_prekey_id ?? 0) + 1) || 1;
        const startOpkId = Number(existing?.next_opk_id ?? 1);
        const { uploadPayload, localState } = await acc.client.generatePrekeyBundlePayload(
          this.mlkem,
          { signedPrekeyId, opkCount: 32, startOpkId },
        );
        await acc.client.uploadPrekeys(uploadPayload);
        const mergedOpks = {
          ...(existing?.one_time_prekeys && typeof existing.one_time_prekeys === "object"
            ? existing.one_time_prekeys
            : {}),
          ...((localState as { one_time_prekeys?: Record<string, unknown> }).one_time_prekeys ?? {}),
        };
        acc.payload.prekey_state = {
          ...(hasSpk && existing?.spk_x25519_priv_b64 ? existing : {}),
          ...localState,
          ...(hasSpk && existing?.spk_x25519_priv_b64
            ? {
                spk_x25519_priv_b64: existing.spk_x25519_priv_b64,
                spk_mlkem_priv_b64: existing.spk_mlkem_priv_b64,
              }
            : {}),
          one_time_prekeys: mergedOpks,
          next_opk_id: startOpkId + 32,
        };
        await this.persistAccountMetadata(accountKey);
      } catch {
        // Fail-soft when server does not support prekeys or is temporarily unavailable.
      }
    })();
    this.inflightPrekeyReplenish.set(accountKey, work);
    try {
      await work;
    } finally {
      this.inflightPrekeyReplenish.delete(accountKey);
    }
  }

  async ensureDmRatchetSession(
    accountKey: string,
    channelId: string,
    peerUserId?: string,
  ): Promise<boolean> {
    const acc = this.accounts.get(accountKey);
    if (!acc || !acc.enabled) return false;
    const normCid = channelId.trim().toLowerCase();
    if (acc.dmRatchets.has(normCid)) return true;
    const dm = acc.dms.find((d) => d.channel_id.trim().toLowerCase() === normCid);
    if (!dm || dm.is_group) return false;
    const targetUserId = (peerUserId || dm.peer_id || "").trim();
    if (!targetUserId) return false;
    try {
      const claimed = await acc.client.claimUserPrekeys(targetUserId);
      const bundle = Array.isArray(claimed)
        ? claimed[0]
        : (claimed as { device_id?: string; bundles?: Record<string, any>[] } | null)?.bundles?.[0] ??
          claimed;
      if (!bundle || typeof bundle !== "object" || !bundle.device_id) {
        return false;
      }
      const { ratchet } = await acc.client.initiateDmRatchetFromPrekeyBundle(
        channelId,
        targetUserId,
        bundle as Record<string, any>,
        this.mlkem,
      );
      acc.dmRatchets.set(normCid, ratchet);
      await this.persistDmRatchet(accountKey, normCid);
      return true;
    } catch {
      return false;
    }
  }

  async cacheDeviceLabel(accountKey: string, deviceId: string, label: string): Promise<void> {
    const acc = this.accounts.get(accountKey);
    const cleaned = sanitizeSingleLineText(label);
    if (!acc || !deviceId || !cleaned) return;
    acc.payload.device_labels_cache = {
      ...(acc.payload.device_labels_cache ?? {}),
      [deviceId.toLowerCase()]: cleaned,
    };
    await this.persistAccountMetadata(accountKey);
  }

  async refreshDirectoryState(
    accountKey: string,
    options: { deferCekUnwrap?: boolean } = {},
  ): Promise<void> {
    const acc = this.accounts.get(accountKey);
    if (!acc) return;
    let dmsOk = false;
    let channelsOk = false;
    const [friends, dms, channels, readStates, me] = await Promise.all([
      acc.client.listFriends().catch(() => acc.friends),
      acc.client.listDms().then((res) => {
        dmsOk = true;
        return res;
      }).catch(() => acc.dms),
      acc.client.listChannels().then((res) => {
        channelsOk = true;
        return res;
      }).catch(() => acc.channels),
      acc.client.listReadStates().catch(() => [...acc.readStates.values()]),
      acc.client.getMe().catch(() => null),
    ]);
    const prevChannelCount = acc.channels.length;
    const prevDmCount = acc.dms.length;
    acc.friends = friends;
    acc.dms = dms;
    acc.channels = channels;
    this.hydrateChannelOccupants(acc, channels);
    acc.readStates = new Map(readStates.map((r) => [r.channel_id, r]));
    if (me && typeof me.role === "string" && me.role.trim()) {
      acc.role = me.role.trim().toLowerCase();
    } else if (!acc.role) {
      acc.role = "member";
    }

    if (
      dmsOk &&
      channelsOk &&
      !(prevChannelCount > 0 && channels.length === 0) &&
      !(prevDmCount > 0 && dms.length === 0)
    ) {
      const activeIds = [
        ...channels.map((c) => c.id),
        ...dms.map((d) => d.channel_id),
      ]
        .map((id) => String(id ?? "").trim().toLowerCase())
        .filter(Boolean);
      if (activeIds.length > 0) {
        void storePruneChannels(accountKey, activeIds).catch(() => {});
      }
    }

    await this.decryptGroupDmNames(acc);
    this.emit({ type: "accounts_changed" });

    if (!options.deferCekUnwrap) {
      void this.backgroundUnwrapAndHydrate(accountKey);
    }
  }

  private openWebSocket(accountKey: string): void {
    const acc = this.accounts.get(accountKey);
    if (!acc || !acc.enabled || this.disposed) return;

    this.clearWakeProbeTimer(accountKey);
    const existing = this.wsMap.get(accountKey);
    if (existing) {
      this.wsMap.delete(accountKey);
      try {
        existing.close(1000, "replace");
      } catch {
        // ignore
      }
    }

    const ws = acc.client.connectWs(
      (event) => {
        if (this.wsMap.get(accountKey) !== ws) return;
        this.lastWsFrameAt.set(accountKey, Date.now());
        this.clearWakeProbeTimer(accountKey);
        const p = (event?.payload && typeof event.payload === "object" ? event.payload : event) as Record<string, any>;
        const cid = String(p?.channel_id ?? "");
        const evType = String(event?.type ?? "");
        if (
          cid &&
          (evType === "message_created" ||
            evType === "message_edited" ||
            evType === "new_message" ||
            evType === "treekem_commit")
        ) {
          void this.enqueueSerial(
            this.wsConvQueues,
            `${accountKey}::${cid.toLowerCase()}`,
            () => this.handleWsEvent(accountKey, event),
          );
        } else {
          void this.handleWsEvent(accountKey, event);
        }
      },
      {
        onClose: () => {
          if (this.wsMap.get(accountKey) !== ws) return;
          this.wsMap.delete(accountKey);
          this.clearWakeProbeTimer(accountKey);
          if (!this.disposed && acc.enabled && acc.connection !== "auth_required") {
            acc.connection = "reconnecting";
            this.emit({ type: "accounts_changed" });
            this.scheduleReconnect(accountKey);
          }
        },
      },
    );
    this.wsMap.set(accountKey, ws);
  }

  private scheduleReconnect(accountKey: string): void {
    if (this.disposed) return;
    const acc = this.accounts.get(accountKey);
    if (!acc || !acc.enabled || acc.connection === "auth_required") return;
    this.clearReconnectTimer(accountKey);
    const attempt = (this.reconnectAttempts.get(accountKey) ?? 0) + 1;
    this.reconnectAttempts.set(accountKey, attempt);
    const base = Math.min(30_000, 1000 * Math.pow(2, Math.min(attempt, 5)));
    const jitter = Math.floor(Math.random() * 800);
    const timer = window.setTimeout(() => {
      this.reconnectTimers.delete(accountKey);
      const cur = this.accounts.get(accountKey);
      if (
        this.disposed ||
        !cur ||
        !cur.enabled ||
        cur.connection === "connected" ||
        cur.connection === "auth_required"
      ) {
        return;
      }
      void this.startAccountSession(accountKey);
    }, base + jitter);
    this.reconnectTimers.set(accountKey, timer);
  }

  private scheduleProactiveRefresh(accountKey: string, overrideDelayMs?: number): void {
    const prev = this.refreshTimers.get(accountKey);
    if (prev !== undefined) window.clearTimeout(prev);
    const acc = this.accounts.get(accountKey);
    if (!acc || !acc.enabled || this.disposed) return;

    const gen = this.sessionGenerations.get(accountKey) ?? 0;
    const exp = jwtExpMs(acc.client.getAccessToken());
    const delay =
      overrideDelayMs !== undefined
        ? Math.max(30_000, overrideDelayMs)
        : exp
          ? Math.max(30_000, Math.min(REFRESH_INTERVAL_MS, exp - Date.now() - 90_000))
          : REFRESH_INTERVAL_MS;
    const timer = window.setTimeout(async () => {
      this.refreshTimers.delete(accountKey);
      if (
        this.disposed ||
        !acc.enabled ||
        this.accounts.get(accountKey) !== acc ||
        (this.sessionGenerations.get(accountKey) ?? 0) !== gen
      ) {
        return;
      }
      try {
        await acc.client.refreshSession();
        if (
          this.disposed ||
          !acc.enabled ||
          this.accounts.get(accountKey) !== acc ||
          (this.sessionGenerations.get(accountKey) ?? 0) !== gen
        ) {
          return;
        }
        await this.persistAccountMetadata(accountKey);
        if (
          this.disposed ||
          !acc.enabled ||
          this.accounts.get(accountKey) !== acc ||
          (this.sessionGenerations.get(accountKey) ?? 0) !== gen
        ) {
          return;
        }
        if (acc.connection === "connected") {
          try {
            acc.client.reauthWs();
          } catch {
            // reconnect handles closed sockets
          }
        }
        this.scheduleProactiveRefresh(accountKey);
      } catch (err) {
        if (
          this.disposed ||
          !acc.enabled ||
          this.accounts.get(accountKey) !== acc ||
          (this.sessionGenerations.get(accountKey) ?? 0) !== gen
        ) {
          return;
        }
        const msg = String(err);
        if (isHttpStatus(err, 401) || msg.includes("401") || msg.toLowerCase().includes("unauthorized")) {
          this.stopAccountTimersAndWs(accountKey);
          acc.connection = "auth_required";
          acc.lastError = "Authentication rejected — re-sign in required";
          this.emit({ type: "accounts_changed" });
          return;
        }
        if (acc.connection === "connected") {
          this.scheduleProactiveRefresh(accountKey, 30_000);
          return;
        }
        this.scheduleReconnect(accountKey);
      }
    }, delay);
    this.refreshTimers.set(accountKey, timer);
  }

  private async handleWsEvent(accountKey: string, frame: Record<string, any>): Promise<void> {
    const acc = this.accounts.get(accountKey);
    if (!acc) return;
    const type = String(frame.type ?? "");
    const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : frame) as Record<string, any>;

    if (type === "auth_ok") {
      this.clearReconnectTimer(accountKey);
      this.clearWakeProbeTimer(accountKey);
      this.lastWsFrameAt.set(accountKey, Date.now());
      const isReconnect = this.connectedOnce.has(accountKey);
      this.connectedOnce.add(accountKey);
      this.reconnectAttempts.set(accountKey, 0);
      acc.connection = "connected";
      acc.lastError = null;
      try {
        acc.client.setPresence(acc.effectivePresence);
      } catch {
        // ignore
      }
      if (isReconnect) {
        void this.refreshDirectoryState(accountKey);
      }
      this.emit({ type: "session_ready", accountKey, isReconnect });
      this.emit({ type: "accounts_changed" });
      return;
    }

    if (type === "pong") {
      return;
    }

    if (type === "presence_update" || type === "user_presence") {
      const uid = String(payload.user_id ?? "");
      const uname = String(payload.username ?? "");
      const nextStatus = payload.status === null ? null : String(payload.status ?? "offline");
      let prevStatus: string | null = null;
      for (const f of acc.friends) {
        if (f.peer_user_id === uid || f.peer_handle.toLowerCase().startsWith(`${uname.toLowerCase()}@`) || f.peer_handle.toLowerCase() === uname.toLowerCase()) {
          prevStatus = f.presence;
          // Preserve unknown presence for remote federated peers
          if (!f.peer_domain || f.peer_domain === acc.payload.home_domain) {
            f.presence = nextStatus;
          }
        }
      }
      this.emit({ type: "presence_change", accountKey, userId: uid, username: uname, previous: prevStatus, next: nextStatus });
      this.emit({ type: "accounts_changed" });
      return;
    }

    if (type === "message_created" || type === "message_edited" || type === "new_message") {
      const channelId = String(payload.channel_id ?? "");
      if (!channelId) return;
      try {
        let unwrappedNewCek = false;
        if (!acc.client.getChannelCek(channelId, Number(payload.epoch ?? 1))) {
          const count = await acc.client.fetchAndUnwrapEnvelopes(channelId, 1);
          unwrappedNewCek = count > 0;
        }
        const is1to1 = this.isDirect1to1Dm(accountKey, channelId);
        const dec = await acc.client.decryptMessagePayload(payload, {
          allowDeniable1to1: is1to1,
        });
        const envBody =
          typeof dec.envelope.body === "string" ? dec.envelope.body : "";
        const authorName =
          String(payload.author_display_name ?? payload.author_username ?? "") ||
          acc.friends.find((f) => f.peer_user_id === dec.author_id)?.display_name ||
          (dec.author_id === acc.payload.user_id ? acc.payload.display_name : dec.author_id.slice(0, 8));
        const cached: CachedMessage = {
          account_key: accountKey,
          channel_id: channelId,
          message_id: dec.id,
          author_id: dec.author_id,
          author_name: authorName,
          epoch: dec.epoch,
          created_at: dec.created_at ?? new Date().toISOString(),
          edited_at: dec.edited_at ?? null,
          reply_to_id: dec.reply_to_id ?? null,
          message_type: dec.message_type || "text",
          body_json: JSON.stringify(dec.envelope),
          search_text: envBody,
          verified: dec.signature_valid,
        };
        await storeUpsertMessages([cached]);
        if (unwrappedNewCek) {
          await this.persistChannelCek(accountKey, channelId);
        }
        if (this.hasActiveDmRatchet(accountKey, channelId)) {
          await this.persistDmRatchet(accountKey, channelId);
        }
        await this.ackDmMessagesIfNeeded(
          accountKey,
          channelId,
          [dec.id],
          Boolean(dec.requires_delivery_ack || payload.requires_delivery_ack),
        );

        // Bump unread counters if not sent by self and not actively open & focused
        if (dec.author_id !== acc.payload.user_id && !this.isConversationFocused(accountKey, channelId)) {
          const dm = acc.dms.find((d) => d.channel_id === channelId);
          if (dm) dm.unread_count = (dm.unread_count || 0) + 1;
          else {
            const rs = acc.readStates.get(channelId);
            if (rs) rs.unread_count = (rs.unread_count || 0) + 1;
          }
        }
        this.emit({ type: "message", accountKey, channelId, message: dec, cached, raw: payload });
        this.emit({ type: "accounts_changed" });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        if (
          err instanceof PortableTofuMismatchError ||
          detail.toLowerCase().includes("tofu") ||
          detail.toLowerCase().includes("mismatch")
        ) {
          const uid = String(payload.author_id ?? "");
          const peerName =
            acc.friends.find((f) => f.peer_user_id === uid)?.display_name ||
            String(payload.author_display_name ?? payload.author_username ?? "") ||
            (uid ? uid.slice(0, 8) : "Peer");
          const fpMatch = /expected\s+([0-9a-f]+).*?got\s+([0-9a-f]+)/i.exec(detail);
          const devMatch = /device:([0-9a-zA-Z-]+)/i.exec(detail);
          this.emit({
            type: "key_changed",
            accountKey,
            userId: uid,
            deviceId: devMatch?.[1],
            peerName,
            detail,
            oldFp: fpMatch?.[1] ?? "pinned",
            newFp: fpMatch?.[2] ?? "changed",
          });
        } else {
          console.warn("[CampfireDesktop] Failed to decrypt incoming WS message:", channelId, detail);
        }
      }
      return;
    }

    if (type === "cek_envelope_available") {
      const channelId = String(payload.channel_id ?? "");
      if (!channelId) return;
      const incomingEpoch = Number(payload.epoch ?? 1);
      if (Number.isFinite(incomingEpoch) && incomingEpoch > 0) {
        const dm = acc.dms.find((d) => d.channel_id === channelId);
        if (dm && incomingEpoch > dm.current_key_epoch) dm.current_key_epoch = incomingEpoch;
        const ch = acc.channels.find((c) => c.id === channelId);
        if (ch && incomingEpoch > ch.current_key_epoch) ch.current_key_epoch = incomingEpoch;
      }
      const count = await acc.client.fetchAndUnwrapEnvelopes(channelId, 1).catch(() => 0);
      if (count > 0) {
        await this.persistChannelCek(accountKey, channelId);
        await this.decryptGroupDmNames(acc);
        this.emit({ type: "cek_updated", accountKey, channelId });
        this.emit({ type: "accounts_changed" });
      }
      return;
    }

    if (type === "cek_rotation_required") {
      const channelId = String(payload.channel_id ?? "");
      void this.refreshDirectoryState(accountKey);
      if (channelId) {
        const count = await acc.client.fetchAndUnwrapEnvelopes(channelId, 1).catch(() => 0);
        if (count > 0) {
          await this.persistChannelCek(accountKey, channelId);
          await this.decryptGroupDmNames(acc);
          this.emit({ type: "cek_updated", accountKey, channelId });
          this.emit({ type: "accounts_changed" });
        }
      }
      return;
    }

    if (type === "treekem_commit") {
      const channelId = String(payload.channel_id ?? "");
      if (!channelId) return;
      const applied = await acc.client.applyTreekemCommitEvent(channelId).catch(() => 0);
      if (applied > 0) {
        const latest = acc.client.getLatestChannelCek(channelId);
        if (latest) {
          const dm = acc.dms.find((d) => d.channel_id === channelId);
          if (dm && latest.epoch > dm.current_key_epoch) dm.current_key_epoch = latest.epoch;
          const ch = acc.channels.find((c) => c.id === channelId);
          if (ch && latest.epoch > ch.current_key_epoch) ch.current_key_epoch = latest.epoch;
        }
        await this.persistTreekemState(accountKey, channelId);
        await this.persistChannelCek(accountKey, channelId);
        await this.decryptGroupDmNames(acc);
        this.emit({ type: "cek_updated", accountKey, channelId });
        this.emit({ type: "accounts_changed" });
      }
      return;
    }

    if (type === "community_migration_announced") {
      try {
        const oldUrl = acc.payload.server_url;
        const verified = await acc.client.verifyAndApplyDomainMigration(payload);
        await registerAllowedOrigin(verified.new_api_base_url);
        let sameHost = false;
        try {
          sameHost =
            new URL(oldUrl).hostname.toLowerCase() ===
            new URL(verified.new_api_base_url).hostname.toLowerCase();
        } catch {
          sameHost = false;
        }
        if (sameHost && acc.payload.ca_pem) {
          await setServerCaPem(verified.new_api_base_url, acc.payload.ca_pem).catch(() => {});
        } else {
          // Never carry a custom CA certificate across a hostname migration.
          acc.payload.ca_pem = null;
          await setServerCaPem(verified.new_api_base_url, null).catch(() => {});
        }
        acc.payload.server_url = verified.new_api_base_url;
        acc.payload.home_domain = verified.new_domain || acc.payload.home_domain;
        acc.payload.server_sig_fingerprint = verified.new_server_sig_fp;
        const pinned = acc.client.getPinnedCommunityRoot();
        if (pinned && acc.payload.pinned_community_root) {
          acc.payload.pinned_community_root = {
            ...acc.payload.pinned_community_root,
            monotonic_seq: pinned.monotonic_seq,
          };
        }
        await this.persistAccount(accountKey);
        this.stopAccountTimersAndWs(accountKey);
        this.reconnectAttempts.set(accountKey, 0);
        this.emit({ type: "accounts_changed" });
        void this.startAccountSession(accountKey);
      } catch (err) {
        console.warn("[CampfireDesktop] Rejected community_migration_announced:", err);
      }
      return;
    }

    if (type === "message_deleted") {
      this.emit({
        type: "message_deleted",
        accountKey,
        channelId: String(payload.channel_id ?? ""),
        messageId: String(payload.message_id ?? payload.id ?? ""),
      });
      return;
    }

    if (type === "messages_expired") {
      const channelId = String(payload.channel_id ?? "");
      const ids = Array.isArray(payload.message_ids) ? payload.message_ids : [];
      for (const rawId of ids) {
        const messageId = String(rawId ?? "");
        if (channelId && messageId) {
          this.emit({ type: "message_deleted", accountKey, channelId, messageId });
        }
      }
      return;
    }

    if (type === "dm_server_purged") {
      // Phase 16.5: Delete-on-Delivery purged the queued copy on the server.
      // NEVER delete from local cache — user keeps their decrypted local history.
      return;
    }

    if (type === "retention_updated") {
      const channelId = String(payload.channel_id ?? "").toLowerCase();
      const dm = acc.dms.find((d) => d.channel_id.toLowerCase() === channelId);
      if (dm) {
        const ttl = payload.disappearing_ttl_seconds;
        dm.disappearing_ttl_seconds =
          typeof ttl === "number" && Number.isInteger(ttl) ? ttl : null;
        if (typeof payload.retention_mode === "string" && payload.retention_mode) {
          dm.retention_mode = payload.retention_mode;
        } else {
          dm.retention_mode = dm.disappearing_ttl_seconds !== null ? "disappearing" : "archive";
        }
        this.emit({ type: "accounts_changed" });
      }
      return;
    }

    if (
      type === "friend_request" ||
      type === "friend_request_received" ||
      type === "friend_updated" ||
      type === "friendship_updated"
    ) {
      if (
        (type === "friend_request" || type === "friend_request_received") &&
        !Boolean(payload.is_quarantined)
      ) {
        this.emit({
          type: "friend_request",
          accountKey,
          fromHandle: String(payload.from_handle ?? payload.peer_handle ?? payload.username ?? "Someone"),
        });
      }
      void this.refreshDirectoryState(accountKey);
      return;
    }

    if (
      type === "dm_created" ||
      type === "dm_updated" ||
      type === "dm_members_updated" ||
      type === "dm_removed" ||
      type === "channel_created" ||
      type === "channel_updated"
    ) {
      void this.refreshDirectoryState(accountKey);
      return;
    }

    if (type === "activity_updated") {
      const uid = String(payload.user_id ?? "");
      const rawAct = payload.activity;
      let activity: RemoteActivity | null = null;
      if (rawAct && typeof rawAct === "object" && !Array.isArray(rawAct)) {
        const rec = rawAct as Record<string, unknown>;
        const appId = Number(rec.app_id);
        const title = sanitizeSingleLineText(String(rec.title ?? "")).slice(0, 128);
        if (Number.isInteger(appId) && appId >= 1 && appId <= 2_147_483_647 && title) {
          activity = {
            app_id: appId,
            title,
            started_at: isValidIsoTimestamp(rec.started_at) ? rec.started_at.trim() : null,
          };
        }
      }
      if (uid) {
        this.emit({ type: "activity_updated", accountKey, userId: uid, activity });
      }
      return;
    }

    if (type.startsWith("dm_call_")) {
      this.emit({ type: "dm_call", accountKey, payload: { ...payload, event_type: type } });
      return;
    }

    if (type === "p2p_signal" || type === "dm_p2p_signal") {
      this.emit({ type: "p2p_signal", accountKey, payload });
      return;
    }

    if (type === "user_avatar_updated") {
      this.emit({
        type: "avatar_updated",
        accountKey,
        userId: String(payload.user_id ?? ""),
        sha256: payload.avatar_sha256 ? String(payload.avatar_sha256) : null,
      });
      return;
    }

    if (type === "custom_emoji_updated") {
      this.emit({
        type: "emoji_updated",
        accountKey,
        action: String(payload.action ?? ""),
        shortcode: String(payload.shortcode ?? ""),
      });
      return;
    }

    if (type === "bot_commands_updated") {
      this.emit({
        type: "bot_commands_updated",
        accountKey,
        channelId: String(payload.channel_id ?? ""),
      });
      return;
    }

    if (type === "occupancy_update") {
      const channelId = String(payload.channel_id ?? "");
      if (!channelId) return;
      const ch = acc.channels.find((c) => c.id.toLowerCase() === channelId.toLowerCase());
      const occCount = Number(payload.occupant_count);
      if (ch && Number.isFinite(occCount)) {
        (ch as Channel & { occupant_count?: number }).occupant_count = occCount;
      }
      const keyId = ch?.id ?? channelId;
      if (Array.isArray(payload.occupants)) {
        const nextOcc: VideoChannelOccupant[] = [];
        for (const raw of payload.occupants) {
          if (!raw || typeof raw !== "object") continue;
          const rec = raw as Record<string, unknown>;
          const uid = String(rec.user_id ?? "").trim();
          if (!uid) continue;
          const name = sanitizeSingleLineText(String(rec.display_name ?? rec.username ?? "")).trim();
          nextOcc.push({ userId: uid, name });
        }
        if (nextOcc.length > 0) {
          acc.channelOccupants.set(keyId, nextOcc);
        } else {
          acc.channelOccupants.delete(keyId);
        }
      } else if (Number.isFinite(occCount) && occCount <= 0) {
        acc.channelOccupants.delete(keyId);
      }
      this.emit({ type: "accounts_changed" });
    }
  }

  private hydrateChannelOccupants(acc: AccountRuntimeState, channels: Channel[]): void {
    for (const ch of channels) {
      if (ch.type !== "video" && ch.type !== "voice") {
        acc.channelOccupants.delete(ch.id);
        continue;
      }
      const ext = ch as Channel & {
        occupant_count?: number;
        occupants?: Array<{ user_id?: unknown; display_name?: unknown; username?: unknown }>;
      };
      if (Array.isArray(ext.occupants)) {
        const nextOcc: VideoChannelOccupant[] = [];
        for (const raw of ext.occupants) {
          if (!raw || typeof raw !== "object") continue;
          const uid = String(raw.user_id ?? "").trim();
          if (!uid) continue;
          const name = sanitizeSingleLineText(String(raw.display_name ?? raw.username ?? "")).trim();
          nextOcc.push({ userId: uid, name });
        }
        if (nextOcc.length > 0) {
          acc.channelOccupants.set(ch.id, nextOcc);
        } else {
          acc.channelOccupants.delete(ch.id);
        }
      } else if (Number(ext.occupant_count) === 0) {
        acc.channelOccupants.delete(ch.id);
      }
    }
  }

  removeLocalChannelOccupant(accountKey: string, channelId: string): void {
    const acc = this.accounts.get(accountKey);
    if (!acc) return;
    const ch = acc.channels.find((c) => c.id.toLowerCase() === channelId.toLowerCase());
    const keyId = ch?.id ?? channelId;
    const cur = acc.channelOccupants.get(keyId);
    if (!cur || cur.length === 0) return;
    const selfId = acc.payload.user_id.trim().toLowerCase();
    const filtered = cur.filter((o) => o.userId.trim().toLowerCase() !== selfId);
    if (filtered.length === cur.length) return;
    if (filtered.length > 0) {
      acc.channelOccupants.set(keyId, filtered);
    } else {
      acc.channelOccupants.delete(keyId);
    }
    this.emit({ type: "accounts_changed" });
  }

  sendActivity(
    accountKey: string,
    activity: RemoteActivity | null,
    visibility: "friends_only" | "all_communities" = "friends_only",
  ): boolean {
    const acc = this.accounts.get(accountKey);
    const ws = this.wsMap.get(accountKey);
    if (!acc || acc.connection !== "connected" || !ws || ws.readyState !== 1) {
      return false;
    }
    try {
      ws.send(
        JSON.stringify({
          type: "set_activity",
          activity: activity
            ? {
                app_id: activity.app_id,
                title: sanitizeSingleLineText(activity.title).slice(0, 128),
                ...(isValidIsoTimestamp(activity.started_at)
                  ? { started_at: activity.started_at.trim() }
                  : {}),
              }
            : null,
          visibility,
        }),
      );
      return true;
    } catch {
      return false;
    }
  }

  clearActivity(accountKey: string): boolean {
    return this.sendActivity(accountKey, null, "friends_only");
  }

  async setGlobalPresence(status: PresenceStatus, syncAll: boolean): Promise<void> {
    this.globalPresence = status;
    this.syncGlobalPresence = syncAll;
    for (const acc of this.accounts.values()) {
      if (!syncAll && acc.payload.presence_override) continue;
      acc.effectivePresence = status;
      if (acc.connection === "connected") {
        try {
          acc.client.setPresence(status);
        } catch {
          // ignore
        }
      }
    }
    this.emit({ type: "accounts_changed" });
  }

  async setAccountPresenceOverride(accountKey: string, status: PresenceStatus | null): Promise<void> {
    const acc = this.accounts.get(accountKey);
    if (!acc) return;
    acc.payload.presence_override = status;
    acc.effectivePresence = status ?? this.globalPresence;
    if (acc.connection === "connected") {
      try {
        acc.client.setPresence(acc.effectivePresence);
      } catch {
        // ignore
      }
    }
    await this.persistAccountMetadata(accountKey);
    this.emit({ type: "accounts_changed" });
  }

  isDirect1to1Dm(accountKey: string, channelId: string): boolean {
    const acc = this.accounts.get(accountKey);
    if (!acc) return false;
    const norm = channelId.trim().toLowerCase();
    const dm = acc.dms.find(
      (d) => d.channel_id.toLowerCase() === norm || d.dm_id.toLowerCase() === norm,
    );
    return Boolean(dm && !dm.is_group);
  }

  async setDmRatchetSession(
    accountKey: string,
    channelId: string,
    ratchet: PortableSpqrDoubleRatchet,
  ): Promise<void> {
    const acc = this.accounts.get(accountKey);
    if (!acc) throw new Error("Account disconnected");
    const normCid = channelId.trim().toLowerCase();
    const prev = acc.dmRatchets.get(normCid);
    if (prev && prev !== ratchet) {
      prev.wipe();
    }
    acc.dmRatchets.set(normCid, ratchet);
    acc.client.setDmRatchet(normCid, ratchet);
    await this.persistDmRatchet(accountKey, normCid);
  }

  hasActiveDmRatchet(accountKey: string, channelId: string): boolean {
    const acc = this.accounts.get(accountKey);
    if (!acc) return false;
    const normCid = channelId.trim().toLowerCase();
    return acc.dmRatchets.has(normCid) || acc.client.hasDmRatchet(normCid);
  }

  shouldSendDeniableDm(accountKey: string, channelId: string): boolean {
    return computeShouldSendDeniableDm({
      supportsDeniableDm: this.supportsDeniableDm(accountKey),
      isDirect1to1Dm: this.isDirect1to1Dm(accountKey, channelId),
      hasActiveDmRatchet: this.hasActiveDmRatchet(accountKey, channelId),
    });
  }

  supportsDeniableDm(accountKey: string): boolean {
    const acc = this.accounts.get(accountKey);
    if (!acc) return false;
    return acc.capabilities.includes("deniable_dm_v1");
  }

  supportsDeleteOnDelivery(accountKey: string): boolean {
    const acc = this.accounts.get(accountKey);
    if (!acc) return false;
    return acc.capabilities.includes("dm_delete_on_delivery");
  }

  async ackDmMessagesIfNeeded(
    accountKey: string,
    channelId: string,
    messageIds: string[],
    forceAck = false,
  ): Promise<void> {
    const acc = this.accounts.get(accountKey);
    if (!acc || messageIds.length === 0) return;
    const norm = channelId.trim().toLowerCase();
    const dm = acc.dms.find(
      (d) => d.channel_id.toLowerCase() === norm || d.dm_id.toLowerCase() === norm,
    );
    if (!dm || dm.is_group) return;
    if (!forceAck && dm.retention_mode !== "delete_on_delivery") return;
    const unique = [...new Set(messageIds.map((m) => m.trim().toLowerCase()).filter(Boolean))];
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      await acc.client.ackDmMessages(dm.dm_id, chunk).catch(() => {});
    }
  }

  async setDmRetention(
    accountKey: string,
    dmId: string,
    mode: "archive" | "disappearing" | "delete_on_delivery",
    ttlSeconds: number | null,
  ): Promise<void> {
    const acc = this.accounts.get(accountKey);
    if (!acc) throw new Error("Account disconnected");
    const res = await acc.client.setDmRetention(
      dmId,
      mode === "disappearing" ? ttlSeconds : null,
      mode,
    );
    const dm = acc.dms.find(
      (d) => d.dm_id.toLowerCase() === dmId.toLowerCase() || d.channel_id.toLowerCase() === dmId.toLowerCase(),
    );
    if (dm) {
      dm.retention_mode =
        typeof res.retention_mode === "string" && res.retention_mode ? res.retention_mode : mode;
      dm.disappearing_ttl_seconds =
        res.disappearing_ttl_seconds === undefined
          ? mode === "disappearing"
            ? ttlSeconds
            : null
          : res.disappearing_ttl_seconds;
    }
    this.emit({ type: "accounts_changed" });
  }

  async updateReadStateLocal(accountKey: string, channelId: string, unreadCount: number, muted?: boolean): Promise<void> {
    const acc = this.accounts.get(accountKey);
    if (!acc) return;
    const dm = acc.dms.find((d) => d.channel_id === channelId);
    if (dm) {
      dm.unread_count = unreadCount;
      if (muted !== undefined) dm.muted = muted;
    }
    const rs = acc.readStates.get(channelId);
    if (rs) {
      rs.unread_count = unreadCount;
      if (muted !== undefined) rs.muted = muted;
    }
    this.emit({ type: "accounts_changed" });
  }

  async markConversationRead(
    accountKey: string,
    channelId: string,
    lastReadMessageId?: string | null,
  ): Promise<void> {
    await this.updateReadStateLocal(accountKey, channelId, 0);
    const acc = this.accounts.get(accountKey);
    if (!acc || acc.connection !== "connected") return;
    try {
      const updated = await acc.client.markChannelRead(channelId, {
        lastReadMessageId: lastReadMessageId ?? null,
      });
      acc.readStates.set(channelId, updated);
      const dm = acc.dms.find((d) => d.channel_id === channelId);
      if (dm) {
        dm.unread_count = updated.unread_count;
      }
      this.emit({ type: "accounts_changed" });
    } catch {
      // Best-effort server read sync; local counter already cleared.
    }
  }

  dispose(): void {
    this.disposed = true;
    this.detachLifecycleListeners();
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const timer of this.wakeProbeTimers.values()) {
      window.clearTimeout(timer);
    }
    this.wakeProbeTimers.clear();
    this.lastWsFrameAt.clear();
    this.inflightStarts.clear();
    this.sessionGenerations.clear();
    for (const key of [...this.accounts.keys()]) {
      this.stopAccountTimersAndWs(key);
      const acc = this.accounts.get(key);
      if (acc) {
        for (const r of acc.dmRatchets.values()) r.wipe();
        acc.dmRatchets.clear();
        acc.client.zeroizeSecrets();
        acc.payload.ik_sig_priv_b64 = "";
        acc.payload.dk_kem_priv_b64 = "";
        acc.payload.access_token = undefined;
        acc.payload.refresh_token = undefined;
        acc.payload.cek_keyring = {};
        acc.payload.dm_ratchet_states = {};
        acc.payload.treekem_states = {};
        acc.payload.prekey_state = undefined;
      }
    }
    this.accounts.clear();
    this.inflightRatchets.clear();
    this.inflightPrekeyReplenish.clear();
  }
}

export function serializeKeypairPayload(client: CampfirePortableClient): {
  ik_sig_pub_b64: string;
  ik_sig_priv_b64: string;
  dk_kem_pub_b64: string;
  dk_kem_priv_b64: string;
} {
  if (!client.sigKeypair || !client.kemKeypair) {
    throw new Error("Client missing generated PQ keypairs");
  }
  return {
    ik_sig_pub_b64: b64Encode(client.sigKeypair.publicKey),
    ik_sig_priv_b64: b64Encode(client.sigKeypair.privateKey),
    dk_kem_pub_b64: b64Encode(client.kemKeypair.publicKey),
    dk_kem_priv_b64: b64Encode(client.kemKeypair.privateKey),
  };
}
