import assert from "node:assert/strict";
import test from "node:test";

interface FakeTimer {
  id: number;
  fn: () => void | Promise<void>;
  delayMs: number;
  interval: boolean;
  cancelled: boolean;
}

class FakeTimerHarness {
  nextId = 1;
  timers = new Map<number, FakeTimer>();
  windowListeners = new Map<string, Set<() => void>>();
  docListeners = new Map<string, Set<() => void>>();
  visibilityState: "visible" | "hidden" = "visible";

  install(): void {
    const self = this;
    (globalThis as any).window = {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string) => {
          if (cmd === "store_list_accounts_sealed") return [];
          return undefined;
        },
      },
      addEventListener(event: string, fn: () => void) {
        let set = self.windowListeners.get(event);
        if (!set) {
          set = new Set();
          self.windowListeners.set(event, set);
        }
        set.add(fn);
      },
      removeEventListener(event: string, fn: () => void) {
        self.windowListeners.get(event)?.delete(fn);
      },
      setTimeout(fn: () => void | Promise<void>, delayMs = 0): number {
        const id = self.nextId++;
        self.timers.set(id, { id, fn, delayMs, interval: false, cancelled: false });
        return id;
      },
      clearTimeout(id: number): void {
        const t = self.timers.get(id);
        if (t) t.cancelled = true;
        self.timers.delete(id);
      },
      setInterval(fn: () => void | Promise<void>, delayMs = 0): number {
        const id = self.nextId++;
        self.timers.set(id, { id, fn, delayMs, interval: true, cancelled: false });
        return id;
      },
      clearInterval(id: number): void {
        const t = self.timers.get(id);
        if (t) t.cancelled = true;
        self.timers.delete(id);
      },
    };
    (globalThis as any).document = {
      get visibilityState() {
        return self.visibilityState;
      },
      addEventListener(event: string, fn: () => void) {
        let set = self.docListeners.get(event);
        if (!set) {
          set = new Set();
          self.docListeners.set(event, set);
        }
        set.add(fn);
      },
      removeEventListener(event: string, fn: () => void) {
        self.docListeners.get(event)?.delete(fn);
      },
    };
  }

  reset(): void {
    this.timers.clear();
    this.windowListeners.clear();
    this.docListeners.clear();
    this.visibilityState = "visible";
  }

  activeTimeouts(predicate?: (t: FakeTimer) => boolean): FakeTimer[] {
    return [...this.timers.values()].filter(
      (t) => !t.interval && !t.cancelled && (predicate ? predicate(t) : true),
    );
  }

  activeIntervals(): FakeTimer[] {
    return [...this.timers.values()].filter((t) => t.interval && !t.cancelled);
  }

  async fireTimer(timer: FakeTimer): Promise<void> {
    if (timer.cancelled || !this.timers.has(timer.id)) return;
    if (!timer.interval) {
      this.timers.delete(timer.id);
    }
    await timer.fn();
  }

  dispatchVisibility(state: "visible" | "hidden"): void {
    this.visibilityState = state;
    for (const fn of this.docListeners.get("visibilitychange") ?? []) {
      fn();
    }
  }
}

const harness = new FakeTimerHarness();
harness.install();

const { AccountManager } = await import("../src/services/accountManager.ts");

function makeJwt(expOffsetSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expOffsetSeconds }),
  ).toString("base64url");
  return `${header}.${payload}.sig`;
}

interface FakeSocket {
  readyState: number;
  closeCalls: Array<{ code?: number; reason?: string }>;
  onEvent: (event: Record<string, any>) => void | Promise<void>;
  onClose?: () => void;
  close(code?: number, reason?: string): void;
  send(data: string): void;
  addEventListener(): void;
  emitClose(): void;
}

interface FakeAccountFixture {
  accountKey: string;
  sockets: FakeSocket[];
  pingCount: number;
  reauthCount: number;
  setPresenceCount: number;
  refreshImpl: () => Promise<Record<string, any>>;
  getInfoImpl: () => Promise<Record<string, any>>;
  sendWsPingImpl: () => void;
  acc: Record<string, any>;
  syncCloseOnClose: boolean;
}

function attachFakeAccount(
  manager: InstanceType<typeof AccountManager>,
  overrides: {
    accountKey?: string;
    accessToken?: string;
    refreshToken?: string;
    syncCloseOnClose?: boolean;
  } = {},
): FakeAccountFixture {
  const accountKey = overrides.accountKey ?? "https://alpha.example::alice";
  const fixture: FakeAccountFixture = {
    accountKey,
    sockets: [],
    pingCount: 0,
    reauthCount: 0,
    setPresenceCount: 0,
    syncCloseOnClose: overrides.syncCloseOnClose ?? false,
    refreshImpl: async () => ({
      access_token: makeJwt(900),
      refresh_token: "rt-2",
    }),
    getInfoImpl: async () => ({
      community_name: "Alpha Campfire",
      home_domain: "alpha.example",
      server_sig_fingerprint_sha384: "aa".repeat(48),
      capabilities: [],
    }),
    sendWsPingImpl: () => {
      fixture.pingCount += 1;
    },
    acc: {},
  };

  let accessToken = overrides.accessToken ?? makeJwt(900);
  let refreshToken = overrides.refreshToken ?? "rt-1";

  const client = {
    getAccessToken: () => accessToken,
    getRefreshToken: () => refreshToken,
    async refreshSession() {
      const res = await fixture.refreshImpl();
      if (typeof res?.access_token === "string") accessToken = res.access_token;
      if (typeof res?.refresh_token === "string") refreshToken = res.refresh_token;
      return res;
    },
    getInfo: () => fixture.getInfoImpl(),
    getPinnedCommunityRoot: () => ({ monotonic_seq: 1 }),
    pinCommunityRoot: async () => ({ monotonic_seq: 1 }),
    getCommunityRoot: async () => null,
    listFriends: async () => [],
    listDms: async () => [],
    listChannels: async () => [],
    listReadStates: async () => [],
    getMe: async () => ({ role: "member" }),
    getPrekeyCount: async () => ({ has_signed_prekey: true, opk_remaining: 32 }),
    connectWs(
      onEvent: (event: Record<string, any>) => void | Promise<void>,
      options: { onClose?: () => void } = {},
    ) {
      const sock: FakeSocket = {
        readyState: 1,
        closeCalls: [],
        onEvent,
        onClose: options.onClose,
        close(code?: number, reason?: string) {
          this.closeCalls.push({ code, reason });
          this.readyState = 2;
          if (fixture.syncCloseOnClose) {
            this.emitClose();
          }
        },
        send() {},
        addEventListener() {},
        emitClose() {
          this.readyState = 3;
          this.onClose?.();
        },
      };
      fixture.sockets.push(sock);
      return sock;
    },
    sendWsPing: () => fixture.sendWsPingImpl(),
    reauthWs: () => {
      fixture.reauthCount += 1;
    },
    setPresence: () => {
      fixture.setPresenceCount += 1;
    },
    exportKeyring: () => ({}),
    exportTreekemStates: () => ({}),
    zeroizeSecrets: () => {},
  };

  fixture.acc = {
    accountKey,
    payload: {
      server_url: "https://alpha.example",
      server_name: "Alpha Campfire",
      home_domain: "alpha.example",
      username: "alice",
      display_name: "Alice",
      user_id: "user-alice",
      device_id: "dev-1",
      ik_sig_pub_b64: "",
      ik_sig_priv_b64: "",
      dk_kem_pub_b64: "",
      dk_kem_priv_b64: "",
      access_token: accessToken,
      refresh_token: refreshToken,
      cek_keyring: {},
    },
    enabled: true,
    connection: "connecting",
    lastError: null,
    effectivePresence: "online",
    client,
    friends: [],
    dms: [],
    channels: [],
    channelOccupants: new Map(),
    readStates: new Map(),
    dmRatchets: new Map(),
    missingHistoricalKeysNotice: false,
    capabilities: [],
    role: "member",
  };

  (manager as any).accounts.set(accountKey, fixture.acc);
  return fixture;
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

test("replaced socket async and sync close events do not flip connection to reconnecting or schedule reconnect", async () => {
  harness.reset();
  const manager = new AccountManager();
  try {
    // Async close after replacement & auth_ok on ws2
    const asyncFix = attachFakeAccount(manager, { accountKey: "https://a.example::alice" });
    (manager as any).openWebSocket(asyncFix.accountKey);
    const ws1 = asyncFix.sockets[0];
    await ws1.onEvent({ type: "auth_ok" });
    await flushMicrotasks();
    assert.equal(asyncFix.acc.connection, "connected");

    (manager as any).openWebSocket(asyncFix.accountKey);
    const ws2 = asyncFix.sockets[1];
    assert.deepEqual(ws1.closeCalls, [{ code: 1000, reason: "replace" }]);
    await ws2.onEvent({ type: "auth_ok" });
    await flushMicrotasks();
    assert.equal(asyncFix.acc.connection, "connected");

    // Stale async frame and stale async close from ws1 must be ignored.
    ws1.emitClose();
    await flushMicrotasks();
    assert.equal(asyncFix.acc.connection, "connected");
    assert.equal((manager as any).wsMap.get(asyncFix.accountKey), ws2);
    assert.equal((manager as any).reconnectTimers.size, 0);
    assert.equal(harness.activeTimeouts().length, 0);

    // Sync close inside existing.close(1000, "replace")
    const syncFix = attachFakeAccount(manager, {
      accountKey: "https://b.example::alice",
      syncCloseOnClose: true,
    });
    (manager as any).openWebSocket(syncFix.accountKey);
    const sWs1 = syncFix.sockets[0];
    await sWs1.onEvent({ type: "auth_ok" });
    await flushMicrotasks();

    (manager as any).openWebSocket(syncFix.accountKey);
    const sWs2 = syncFix.sockets[1];
    assert.deepEqual(sWs1.closeCalls, [{ code: 1000, reason: "replace" }]);
    assert.equal((manager as any).wsMap.get(syncFix.accountKey), sWs2);
    assert.equal((manager as any).reconnectTimers.has(syncFix.accountKey), false);
    assert.equal(harness.activeTimeouts().length, 0);

    await sWs2.onEvent({ type: "auth_ok" });
    await flushMicrotasks();
    assert.equal(syncFix.acc.connection, "connected");
  } finally {
    manager.dispose();
  }
});

test("auth_ok cancels pending reconnectTimers and wakeProbeTimers", async () => {
  harness.reset();
  const manager = new AccountManager();
  try {
    const fix = attachFakeAccount(manager);
    (manager as any).openWebSocket(fix.accountKey);
    const ws1 = fix.sockets[0];

    // Seed stale reconnect and wake probe timers before auth_ok arrives.
    const reconnectTimer = globalThis.window.setTimeout(() => {
      throw new Error("stale reconnect timer should have been cancelled");
    }, 2_000);
    const wakeProbeTimer = globalThis.window.setTimeout(() => {
      throw new Error("stale wake probe timer should have been cancelled");
    }, 5_000);
    (manager as any).reconnectTimers.set(fix.accountKey, reconnectTimer);
    (manager as any).wakeProbeTimers.set(fix.accountKey, wakeProbeTimer);
    (manager as any).reconnectAttempts.set(fix.accountKey, 1);

    await ws1.onEvent({ type: "auth_ok" });
    await flushMicrotasks();

    assert.equal(fix.acc.connection, "connected");
    assert.equal((manager as any).reconnectAttempts.get(fix.accountKey), 0);
    assert.equal((manager as any).reconnectTimers.has(fix.accountKey), false);
    assert.equal((manager as any).wakeProbeTimers.has(fix.accountKey), false);
    assert.equal(harness.activeTimeouts().length, 0);
  } finally {
    manager.dispose();
  }
});

test("visibilitychange resume during in-flight startAccountSession deduplicates to a single WebSocket", async () => {
  harness.reset();
  const manager = new AccountManager();
  try {
    const fix = attachFakeAccount(manager);
    let getInfoCalls = 0;
    let resolveInfo!: (val: Record<string, any>) => void;
    fix.getInfoImpl = () => {
      getInfoCalls += 1;
      return new Promise((resolve) => {
        resolveInfo = resolve;
      });
    };
    fix.acc.connection = "reconnecting";
    (manager as any).reconnectAttempts.set(fix.accountKey, 1);
    (manager as any).attachLifecycleListeners();

    const p1 = manager.startAccountSession(fix.accountKey);
    const p2 = manager.startAccountSession(fix.accountKey);
    harness.dispatchVisibility("visible");
    assert.equal(getInfoCalls, 1);

    resolveInfo({
      community_name: "Alpha Campfire",
      home_domain: "alpha.example",
      server_sig_fingerprint_sha384: "aa".repeat(48),
      capabilities: [],
    });
    await Promise.all([p1, p2]);
    await flushMicrotasks();

    assert.equal(getInfoCalls, 1);
    assert.equal(fix.sockets.length, 1);
    await fix.sockets[0].onEvent({ type: "auth_ok" });
    await flushMicrotasks();
    assert.equal(fix.acc.connection, "connected");
  } finally {
    manager.dispose();
  }
});

test("throttled ping loop probes with 5s grace window instead of killing healthy socket, and reconnects once on dead socket", async () => {
  harness.reset();
  const origNow = Date.now;
  let nowMs = 1_000_000;
  Date.now = () => nowMs;
  const manager = new AccountManager();
  try {
    const fix = attachFakeAccount(manager);
    (manager as any).openWebSocket(fix.accountKey);
    const ws1 = fix.sockets[0];
    await ws1.onEvent({ type: "auth_ok" });
    await flushMicrotasks();
    assert.equal(fix.acc.connection, "connected");

    (manager as any).startPingLoop();
    const [pingInterval] = harness.activeIntervals();
    assert.ok(pingInterval);

    // Simulate background WebView timer throttling (>65s elapsed since last JSON frame).
    nowMs += 70_000;
    await harness.fireTimer(pingInterval);

    // Must NOT tear down immediately; must send ping and arm 5s probe timer.
    assert.equal(fix.acc.connection, "connected");
    assert.equal(ws1.closeCalls.length, 0);
    assert.equal(fix.pingCount, 1);
    const probes1 = harness.activeTimeouts((t) => t.delayMs === 5_000);
    assert.equal(probes1.length, 1);

    // Pong arrives before timeout -> clears probe and stays connected.
    nowMs += 100;
    await ws1.onEvent({ type: "pong" });
    await flushMicrotasks();
    assert.equal((manager as any).wakeProbeTimers.has(fix.accountKey), false);
    assert.equal(harness.activeTimeouts((t) => t.delayMs === 5_000).length, 0);
    assert.equal(fix.acc.connection, "connected");

    // Simulate a genuinely dead socket: throttled tick sends probe, no pong arrives within 5s.
    nowMs += 70_000;
    await harness.fireTimer(pingInterval);
    assert.equal(fix.pingCount, 2);
    const [deadProbe] = harness.activeTimeouts((t) => t.delayMs === 5_000);
    assert.ok(deadProbe);

    nowMs += 5_000;
    await harness.fireTimer(deadProbe);

    assert.deepEqual(ws1.closeCalls, [{ code: 1006, reason: "pong_timeout" }]);
    assert.equal(fix.acc.connection, "reconnecting");
    assert.equal((manager as any).wsMap.has(fix.accountKey), false);
    assert.equal((manager as any).reconnectTimers.has(fix.accountKey), true);
    const reconnectTimerId = (manager as any).reconnectTimers.get(fix.accountKey);

    // Late async close from the dead socket must not double-schedule reconnect.
    ws1.emitClose();
    await flushMicrotasks();
    assert.equal((manager as any).reconnectTimers.get(fix.accountKey), reconnectTimerId);
    assert.equal((manager as any).reconnectAttempts.get(fix.accountKey), 1);
  } finally {
    Date.now = origNow;
    manager.dispose();
  }
});

test("scheduleProactiveRefresh retries in 30s on transient error while connected, and stops on 401", async () => {
  harness.reset();
  const manager = new AccountManager();
  try {
    const fix = attachFakeAccount(manager);
    (manager as any).openWebSocket(fix.accountKey);
    const ws1 = fix.sockets[0];
    await ws1.onEvent({ type: "auth_ok" });
    await flushMicrotasks();

    // Transient network error while connected must keep WS open and retry refresh in 30s.
    fix.refreshImpl = async () => {
      throw new Error("network timeout");
    };
    (manager as any).scheduleProactiveRefresh(fix.accountKey);
    const refreshId1 = (manager as any).refreshTimers.get(fix.accountKey);
    const refreshTimer1 = harness.timers.get(refreshId1)!;
    assert.ok(refreshTimer1);

    await harness.fireTimer(refreshTimer1);
    await flushMicrotasks();

    assert.equal(fix.acc.connection, "connected");
    assert.equal(ws1.closeCalls.length, 0);
    assert.equal((manager as any).reconnectTimers.size, 0);
    const refreshId2 = (manager as any).refreshTimers.get(fix.accountKey);
    const refreshTimer2 = harness.timers.get(refreshId2)!;
    assert.ok(refreshTimer2);
    assert.equal(refreshTimer2.delayMs, 30_000);

    // 401 error must stop socket & timers and transition to auth_required.
    fix.refreshImpl = async () => {
      const err: any = new Error("HTTP 401 Unauthorized");
      err.status = 401;
      throw err;
    };
    await harness.fireTimer(refreshTimer2);
    await flushMicrotasks();

    assert.equal(fix.acc.connection, "auth_required");
    assert.deepEqual(ws1.closeCalls, [{ code: 1000, reason: "disconnect" }]);
    assert.equal((manager as any).wsMap.has(fix.accountKey), false);
    assert.equal((manager as any).reconnectTimers.size, 0);
    assert.equal((manager as any).refreshTimers.size, 0);
  } finally {
    manager.dispose();
  }
});

test("stopAccountTimersAndWs / setAccountEnabled(false) during in-flight start prevents orphan socket and ignores late close", async () => {
  harness.reset();
  const manager = new AccountManager();
  try {
    const fix = attachFakeAccount(manager);
    let resolveInfo!: (val: Record<string, any>) => void;
    fix.getInfoImpl = () =>
      new Promise((resolve) => {
        resolveInfo = resolve;
      });

    const startPromise = manager.startAccountSession(fix.accountKey);
    await manager.setAccountEnabled(fix.accountKey, false);

    resolveInfo({
      community_name: "Alpha Campfire",
      home_domain: "alpha.example",
      server_sig_fingerprint_sha384: "aa".repeat(48),
      capabilities: [],
    });
    await startPromise;
    await flushMicrotasks();

    assert.equal(fix.sockets.length, 0);
    assert.equal(fix.acc.connection, "offline");
    assert.equal((manager as any).wsMap.size, 0);
    assert.equal((manager as any).reconnectTimers.size, 0);

    // Also verify stopping an already-open socket ignores its late async close event.
    fix.acc.enabled = true;
    (manager as any).openWebSocket(fix.accountKey);
    const ws = fix.sockets[0];
    await ws.onEvent({ type: "auth_ok" });
    await flushMicrotasks();
    assert.equal(fix.acc.connection, "connected");

    (manager as any).stopAccountTimersAndWs(fix.accountKey);
    assert.deepEqual(ws.closeCalls, [{ code: 1000, reason: "disconnect" }]);
    ws.emitClose();
    await flushMicrotasks();

    assert.equal((manager as any).wsMap.size, 0);
    assert.equal((manager as any).reconnectTimers.size, 0);
  } finally {
    manager.dispose();
  }
});
