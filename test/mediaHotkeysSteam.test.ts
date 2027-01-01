import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { HotkeyService, normalizeHotkeyStatus } from "../src/services/hotkeyService.ts";
import {
  AUDIO_PROCESSING_STORAGE_KEY,
  LiveKitJsMediaTransport,
  clampVolume,
  formatMediaConnectError,
  loadAudioProcessingPrefs,
  setActiveAudioProcessingPrefs,
  shouldUseWssProxy,
  validateSframeMek,
  type LiveKitLikeModule,
  type LiveKitLikeParticipant,
  type LiveKitLikePublication,
  type LiveKitLikeRoom,
} from "../src/services/mediaTransport.ts";
import {
  APP_AUDIO_PCM_EVENT,
  AppAudioLoopbackTrack,
  NativeRustMediaTransport,
  pcmS16LeBase64ToFloat32,
  setPreferredAppAudioTargetId,
  type AppAudioPcmPayload,
  type LoopbackAudioContext,
} from "../src/services/nativeMediaBridge.ts";
import {
  getMediaHeaderStatus,
  getVoiceDockStatus,
} from "../src/utils/mediaStatus.ts";
import {
  SteamPresenceService,
  isServerExcluded,
  mapSteamVisibilityToWire,
  sanitizeHiddenAppIds,
} from "../src/services/steamPresence.ts";

function makeFakeRoom(remoteParticipants: LiveKitLikeParticipant[] = []): {
  room: LiveKitLikeRoom;
  handlers: Map<string, Array<(...args: any[]) => void>>;
  calls: string[];
} {
  const handlers = new Map<string, Array<(...args: any[]) => void>>();
  const calls: string[] = [];
  const localParticipant = {
    identity: "me",
    name: "Me",
    isMicrophoneEnabled: true,
    isCameraEnabled: false,
    isScreenShareEnabled: false,
    trackPublications: new Map<string, LiveKitLikePublication>(),
    async setMicrophoneEnabled(enabled: boolean) {
      calls.push(`mic:${enabled}`);
      localParticipant.isMicrophoneEnabled = enabled;
    },
    async setCameraEnabled(enabled: boolean) {
      calls.push(`cam:${enabled}`);
      localParticipant.isCameraEnabled = enabled;
    },
    async publishTrack(_track: MediaStreamTrack, opts?: Record<string, unknown>) {
      calls.push(`publish:${String(opts?.source ?? "")}`);
    },
    async unpublishTrack(_track: MediaStreamTrack) {
      calls.push("unpublish");
    },
  };

  const remoteMap = new Map<string, LiveKitLikeParticipant>(
    remoteParticipants.map((p) => [p.identity, p]),
  );

  const room: LiveKitLikeRoom = {
    localParticipant,
    remoteParticipants: remoteMap,
    on(event, listener) {
      const list = handlers.get(event) ?? [];
      list.push(listener);
      handlers.set(event, list);
      return room;
    },
    async connect(url, token) {
      calls.push(`connect:${url}:${token}`);
    },
    async disconnect() {
      calls.push("disconnect");
    },
    async setE2EEEnabled(enabled) {
      calls.push(`e2ee:${enabled}`);
    },
    async switchActiveDevice(kind, deviceId) {
      calls.push(`switch:${kind}:${deviceId}`);
    },
  };

  return { room, handlers, calls };
}

function makeFakeLk(opts: {
  e2eeSupported: boolean;
  room?: LiveKitLikeRoom;
  onSetKey?: (buf: ArrayBufferLike) => void;
  onRoomOptions?: (roomOpts: Record<string, unknown>) => void;
  connectThrows?: Error;
}): LiveKitLikeModule {
  return {
    isE2EESupported: () => opts.e2eeSupported,
    ExternalE2EEKeyProvider: class {
      async setKey(key: ArrayBufferLike) {
        opts.onSetKey?.(key);
      }
    },
    Room: class {
      constructor(roomOpts: Record<string, unknown>) {
        opts.onRoomOptions?.(roomOpts);
        const r = opts.room ?? makeFakeRoom().room;
        if (opts.connectThrows) {
          const orig = r.connect.bind(r);
          r.connect = async () => {
            await orig("", "");
            throw opts.connectThrows;
          };
        }
        return r as any;
      }
    } as any,
    RoomEvent: {
      ParticipantConnected: "participantConnected",
      ParticipantDisconnected: "participantDisconnected",
      TrackSubscribed: "trackSubscribed",
      TrackUnsubscribed: "trackUnsubscribed",
      TrackPublished: "trackPublished",
      TrackUnpublished: "trackUnpublished",
      TrackMuted: "trackMuted",
      TrackUnmuted: "trackUnmuted",
      LocalTrackPublished: "localTrackPublished",
      LocalTrackUnpublished: "localTrackUnpublished",
      ActiveSpeakersChanged: "activeSpeakersChanged",
      Reconnecting: "reconnecting",
      Reconnected: "reconnected",
      Disconnected: "disconnected",
    },
    Track: {
      Source: {
        Camera: "camera",
        ScreenShare: "screen_share",
        ScreenShareAudio: "screen_share_audio",
      },
    },
  };
}

function makeFakeWorker(): Worker {
  return { terminate() {} } as unknown as Worker;
}

function makeFakeTrack(id: string, kind: "video" | "audio"): {
  track: MediaStreamTrack;
  fireEnded: () => void;
  stopped: () => boolean;
} {
  let isStopped = false;
  const listeners = new Map<string, Array<() => void>>();
  const track = {
    id,
    kind,
    stop() {
      isStopped = true;
    },
    addEventListener(name: string, fn: () => void) {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    removeEventListener(name: string, fn: () => void) {
      const list = listeners.get(name) ?? [];
      listeners.set(
        name,
        list.filter((item) => item !== fn),
      );
    },
  } as unknown as MediaStreamTrack;
  return {
    track,
    fireEnded() {
      for (const fn of listeners.get("ended") ?? []) fn();
    },
    stopped: () => isStopped,
  };
}

test("loadAudioProcessingPrefs reads saved DSP settings and passes them to microphone capture", async () => {
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  });
  try {
    assert.deepEqual(loadAudioProcessingPrefs(), {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
    store.set(
      AUDIO_PROCESSING_STORAGE_KEY,
      JSON.stringify({ echoCancellation: false, noiseSuppression: true, autoGainControl: false }),
    );
    // Plaintext localStorage must be ignored in favor of encrypted activeAudioProcessingPrefs.
    assert.deepEqual(loadAudioProcessingPrefs(), {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
    setActiveAudioProcessingPrefs({
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: false,
    });
    assert.deepEqual(loadAudioProcessingPrefs(), {
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: false,
    });

    const capturedRoomOpts: Record<string, unknown>[] = [];
    const capturedMicOpts: unknown[] = [];
    const base = makeFakeRoom();
    const origSetMic = base.room.localParticipant.setMicrophoneEnabled.bind(base.room.localParticipant);
    base.room.localParticipant.setMicrophoneEnabled = async (enabled, opts) => {
      capturedMicOpts.push({ enabled, opts });
      return origSetMic(enabled, opts);
    };
    const lk: LiveKitLikeModule = {
      ...makeFakeLk({ e2eeSupported: true, room: base.room }),
      Room: class {
        constructor(opts: Record<string, unknown>) {
          capturedRoomOpts.push(opts);
          return base.room as any;
        }
      } as any,
    };

    const t = new LiveKitJsMediaTransport({
      lkLoader: async () => lk,
      getPlatform: async () => "windows",
      createWorker: () => makeFakeWorker(),
      createAudioContext: () => null,
      createAudioElement: () => null,
    });
    await t.connect({
      mode: "channel",
      accountKey: "acc1",
      channelId: "ch1",
      title: "Lounge",
      serverUrl: "https://example.test",
      livekitUrl: "wss://lk.example.test",
      token: "tok",
      mek: new Uint8Array(32).fill(7),
      inputMode: "voice_activity",
    });

    assert.deepEqual(capturedRoomOpts[0]?.audioCaptureDefaults, {
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: false,
    });
    assert.deepEqual(capturedMicOpts[0], {
      enabled: true,
      opts: { echoCancellation: false, noiseSuppression: true, autoGainControl: false },
    });
    await t.disconnect();
  } finally {
    setActiveAudioProcessingPrefs(undefined);
    if (prevStorage) {
      Object.defineProperty(globalThis, "localStorage", prevStorage);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
  }
});

test("media helpers clamp volume, validate 32-byte MEK, and gate WSS proxy", () => {
  assert.equal(clampVolume(-0.5), 0);
  assert.equal(clampVolume(1.35), 1.35);
  assert.equal(clampVolume(5), 2);
  assert.equal(clampVolume(Number.NaN), 1);

  assert.equal(validateSframeMek(null), false);
  assert.equal(validateSframeMek(new Uint8Array(16)), false);
  assert.equal(validateSframeMek(new Uint8Array(32)), true);

  assert.equal(shouldUseWssProxy("-----BEGIN CERT-----", "wss://lan.local/rtc"), true);
  assert.equal(shouldUseWssProxy("-----BEGIN CERT-----", "ws://lan.local/rtc"), false);
  assert.equal(shouldUseWssProxy(null, "wss://pub.example/rtc"), false);
  assert.equal(shouldUseWssProxy("-----BEGIN CERT-----", "https://lan.local"), false);
});

test("MediaTransport fails closed when E2EE unsupported or MEK invalid", async () => {
  let proxyStarted = false;
  const t1 = new LiveKitJsMediaTransport({
    lkLoader: async () => makeFakeLk({ e2eeSupported: false }),
    proxyOps: {
      startWss: async () => {
        proxyStarted = true;
        return { proxy_id: "p1", local_ws_url: "ws://127.0.0.1:9999" };
      },
      stopWss: async () => {},
    },
    createWorker: () => null,
    createAudioContext: () => null,
    createAudioElement: () => null,
  });

  const goodMek = new Uint8Array(32).fill(7);
  await assert.rejects(
    t1.connect({
      mode: "channel",
      accountKey: "acc1",
      channelId: "ch1",
      title: "Lounge",
      serverUrl: "https://example.org",
      caPem: "CERT",
      livekitUrl: "wss://example.org/lk",
      token: "tok",
      mek: goodMek,
    }),
    /SFrame E2EE/i,
  );
  assert.equal(proxyStarted, false);
  assert.equal(t1.getState().status, "error");
  assert.ok(t1.getState().e2eeBlockedReason);
  assert.ok(goodMek.every((b) => b === 0));

  const badMek = new Uint8Array(12).fill(9);
  const t2 = new LiveKitJsMediaTransport({
    lkLoader: async () => makeFakeLk({ e2eeSupported: true }),
    createWorker: () => null,
    createAudioContext: () => null,
    createAudioElement: () => null,
  });
  await assert.rejects(
    t2.connect({
      mode: "channel",
      accountKey: "acc1",
      channelId: "ch1",
      title: "Lounge",
      serverUrl: "https://example.org",
      livekitUrl: "wss://example.org/lk",
      token: "tok",
      mek: badMek,
    }),
    /32-byte SFrame MEK/i,
  );
  assert.ok(badMek.every((b) => b === 0));
});

test("MediaTransport zeroes MEK, manages proxy teardown, opt-in screen share, and calls leaveChannel/stopStream", async () => {
  const screenFake = makeFakeTrack("scr-1", "video");
  const subChanges: boolean[] = [];
  const remote: LiveKitLikeParticipant = {
    identity: "peer-1",
    name: "Alice",
    isMicrophoneEnabled: true,
    isScreenShareEnabled: true,
    trackPublications: new Map<string, LiveKitLikePublication>([
      [
        "pub-scr",
        {
          kind: "video",
          source: "screen_share",
          track: { mediaStreamTrack: screenFake.track, kind: "video" },
          setSubscribed: (s: boolean) => subChanges.push(s),
        },
      ],
    ]),
  };

  const { room, calls } = makeFakeRoom([remote]);
  const proxyEvents: string[] = [];
  const apiEvents: string[] = [];
  let setKeyBytesLen = 0;

  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () =>
      makeFakeLk({
        e2eeSupported: true,
        room,
        onSetKey: (buf) => {
          setKeyBytesLen = buf.byteLength;
        },
      }),
    proxyOps: {
      startWss: async () => {
        proxyEvents.push("start");
        return { proxy_id: "px-42", local_ws_url: "ws://127.0.0.1:4242" };
      },
      stopWss: async (pid) => {
        proxyEvents.push(`stop:${pid}`);
      },
    },
    getDisplayMedia: async () =>
      ({
        getVideoTracks: () => [screenFake.track],
        getAudioTracks: () => [],
        getTracks: () => [screenFake.track],
      }) as unknown as MediaStream,
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
    audioOutputOps: { listOutputs: async () => [], applyOutput: async () => 0 },
  });

  const mek = new Uint8Array(32).fill(0xab);
  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch-video",
    title: "Watch Party",
    serverUrl: "https://lan.local",
    caPem: "-----BEGIN CERTIFICATE-----\nabc",
    livekitUrl: "wss://lan.local/rtc",
    token: "jwt-1",
    mek,
    roomApi: {
      leaveChannel: async (cid) => {
        apiEvents.push(`leave:${cid}`);
      },
      startStream: async (cid) => {
        apiEvents.push(`startStream:${cid}`);
      },
      stopStream: async (cid) => {
        apiEvents.push(`stopStream:${cid}`);
      },
    },
  });

  assert.equal(setKeyBytesLen, 32);
  assert.ok(mek.every((b) => b === 0), "MEK must be zeroed in finally");
  assert.ok(calls.includes("e2ee:true"));
  assert.deepEqual(proxyEvents, ["start"]);

  // Remote screen share defaults to watched=false (opt-in!)
  const peerTile = transport.getState().participants.find((p) => p.identity === "peer-1");
  assert.ok(peerTile);
  assert.equal(peerTile.screenSharing, true);
  assert.equal(peerTile.screenWatched, false);
  assert.equal(peerTile.screenTrack, null);
  assert.equal(subChanges[0], false);

  // Per-participant volume clamped to 0..2
  transport.setParticipantVolume("peer-1", 3.5);
  assert.equal(
    transport.getState().participants.find((p) => p.identity === "peer-1")?.volume,
    2,
  );
  transport.setParticipantVolume("peer-1", -1);
  assert.equal(
    transport.getState().participants.find((p) => p.identity === "peer-1")?.volume,
    0,
  );

  // Start watching stream
  transport.setScreenWatched("peer-1", true);
  assert.equal(
    transport.getState().participants.find((p) => p.identity === "peer-1")?.screenWatched,
    true,
  );
  assert.equal(subChanges[subChanges.length - 1], true);

  // Start local screen share & disconnect -> calls stopStream, leaveChannel, stopWss
  const started = await transport.startScreenShare({ preset: "720p30" });
  assert.equal(started, true);
  assert.ok(apiEvents.includes("startStream:ch-video"));

  await transport.disconnect();
  assert.ok(apiEvents.includes("stopStream:ch-video"));
  assert.ok(apiEvents.includes("leave:ch-video"));
  assert.deepEqual(proxyEvents, ["start", "stop:px-42"]);
  assert.equal(screenFake.stopped(), true);
});

test("MediaTransport stops LAN proxy on connect error", async () => {
  const { room } = makeFakeRoom();
  const proxyEvents: string[] = [];
  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () =>
      makeFakeLk({
        e2eeSupported: true,
        room,
        connectThrows: new Error("SFU unreachable"),
      }),
    proxyOps: {
      startWss: async () => {
        proxyEvents.push("start");
        return { proxy_id: "px-err", local_ws_url: "ws://127.0.0.1:4343" };
      },
      stopWss: async (pid) => {
        proxyEvents.push(`stop:${pid}`);
      },
    },
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
  });

  const mek = new Uint8Array(32).fill(5);
  await assert.rejects(
    transport.connect({
      mode: "dm_call",
      accountKey: "acc1",
      channelId: "dm1",
      dmId: "dm1",
      callId: "c1",
      title: "Alice",
      serverUrl: "https://lan.local",
      caPem: "CERT",
      livekitUrl: "wss://lan.local/rtc",
      token: "t",
      mek,
    }),
    /SFU unreachable/,
  );
  assert.deepEqual(proxyEvents, ["start", "stop:px-err"]);
  assert.ok(mek.every((b) => b === 0));
});

test("HotkeyService handles PTT press, 150ms release delay, re-press cancel, mute toggle, and cleanup", async () => {
  const events: string[] = [];
  let listenerFn: ((ev: { payload: { action: string; pressed: boolean } }) => void) | null = null;
  let nextTimerId = 1;
  const timers = new Map<number, { fn: () => void; ms: number }>();

  const svc = new HotkeyService({
    invokeFn: async (cmd) => {
      events.push(`invoke:${cmd}`);
      return {
        backend: "wayland-portal",
        active: cmd === "hotkeys_configure",
        ptt_binding: "Ctrl+Space",
        mute_binding: "Ctrl+Shift+M",
        error: null,
      } as any;
    },
    listenFn: async (_ev, handler) => {
      listenerFn = handler;
      return () => {
        events.push("unlisten");
        listenerFn = null;
      };
    },
    setTimeoutFn: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (id) => {
      timers.delete(id as unknown as number);
    },
    onPttMicChange: (enabled, pressed) => {
      events.push(`ptt:${enabled}:${pressed}`);
    },
    onMuteToggle: () => {
      events.push("mute:toggle");
    },
  });

  const st = await svc.configure({
    enabled: true,
    inputMode: "push_to_talk",
    pttBinding: "Ctrl+Space",
    muteBinding: "Ctrl+Shift+M",
    pttReleaseDelayMs: 150,
  });
  assert.equal(st.backend, "wayland-portal");
  assert.equal(st.active, true);
  assert.ok(listenerFn);

  // Press -> immediate mic open
  listenerFn!({ payload: { action: "ptt", pressed: true } });
  assert.deepEqual(events.slice(-1), ["ptt:true:true"]);

  // Release -> delayed 150ms, not immediately muted
  listenerFn!({ payload: { action: "ptt", pressed: false } });
  assert.equal(timers.size, 1);
  const firstTimer = [...timers.entries()][0];
  assert.equal(firstTimer[1].ms, 150);

  // Re-press before delay expires -> cancels pending timer
  listenerFn!({ payload: { action: "ptt", pressed: true } });
  assert.equal(timers.size, 0);

  // Release again and let timer fire -> mutes
  listenerFn!({ payload: { action: "ptt", pressed: false } });
  assert.equal(timers.size, 1);
  const [secondId, second] = [...timers.entries()][0];
  timers.delete(secondId);
  second.fn();
  assert.deepEqual(events.slice(-1), ["ptt:false:false"]);

  // Mute toggle fires on pressed=true only
  listenerFn!({ payload: { action: "mute", pressed: false } });
  listenerFn!({ payload: { action: "mute", pressed: true } });
  assert.equal(events.filter((e) => e === "mute:toggle").length, 1);

  // Disable / dispose cancels pending timers & unlistens
  listenerFn!({ payload: { action: "ptt", pressed: false } });
  assert.equal(timers.size, 1);
  svc.dispose();
  assert.equal(timers.size, 0);
  assert.ok(events.includes("unlisten"));
  assert.ok(events.includes("invoke:hotkeys_stop"));

  assert.equal(
    normalizeHotkeyStatus({
      backend: "x11-xinput2",
      active: true,
      ptt_binding: "Mouse4",
      mute_binding: null,
      error: null,
    }).backend,
    "x11-xinput2",
  );
});

test("SteamPresenceService is OFF by default, sends only on change, respects exclusions/hidden IDs, and clears on exit/disable", async () => {
  let detectCalls = 0;
  let lastHiddenIds: number[] = [];
  let fakeDetected: { app_id: number; title: string } | null = null;
  let intervalCb: (() => void) | null = null;
  const sent: Array<{ ak: string; title: string; vis: string }> = [];
  const cleared: string[] = [];

  const svc = new SteamPresenceService({
    detectFn: async (hidden) => {
      detectCalls += 1;
      lastHiddenIds = hidden;
      return fakeDetected;
    },
    getAccounts: () => [
      { accountKey: "acc-main", serverUrl: "https://main.example", connected: true },
      { accountKey: "acc-work", serverUrl: "https://work.example", connected: true },
    ],
    sendActivity: (ak, act, vis) => {
      sent.push({ ak, title: act.title, vis });
    },
    clearActivity: (ak) => {
      cleared.push(ak);
    },
    setIntervalFn: (fn) => {
      intervalCb = fn;
      return 1 as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: () => {
      intervalCb = null;
    },
    nowIso: () => "2026-12-28T12:00:00Z",
  });

  // Strictly OFF by default -> zero IPC calls
  svc.updateConfig({
    enabled: false,
    visibility: "friends_only",
    excludedServers: [],
    hiddenAppIds: [570],
  });
  await svc.pollOnce();
  assert.equal(detectCalls, 0);
  assert.equal(intervalCb, null);

  // Enable with excluded server & hidden app IDs
  fakeDetected = { app_id: 1091500, title: "Cyberpunk 2077" };
  svc.updateConfig({
    enabled: true,
    visibility: "server",
    excludedServers: ["acc-work"],
    hiddenAppIds: [570, -1, 570, 730],
  });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(detectCalls, 1);
  assert.deepEqual(lastHiddenIds, [570, 730]);
  assert.deepEqual(sent, [{ ak: "acc-main", title: "Cyberpunk 2077", vis: "all_communities" }]);

  // Polling same game again must NOT re-send
  await svc.pollOnce();
  assert.equal(sent.length, 1);

  // Game exit -> immediately clears
  fakeDetected = null;
  await svc.pollOnce();
  assert.deepEqual(cleared, ["acc-main"]);

  // Detect new game then disable -> clears immediately and stops timer
  fakeDetected = { app_id: 400, title: "Portal" };
  await svc.pollOnce();
  assert.equal(sent.length, 2);
  svc.updateConfig({
    enabled: false,
    visibility: "friends_only",
    excludedServers: [],
    hiddenAppIds: [],
  });
  assert.equal(intervalCb, null);
  assert.deepEqual(cleared, ["acc-main", "acc-main"]);

  assert.deepEqual(sanitizeHiddenAppIds([10, 0, -5, 10, "42", Number.NaN]), [10, 42]);
  assert.equal(mapSteamVisibilityToWire("server"), "all_communities");
  assert.equal(mapSteamVisibilityToWire("friends_only"), "friends_only");
  assert.equal(
    isServerExcluded({ accountKey: "a", serverUrl: "https://x.test/", connected: true }, ["https://x.test"]),
    true,
  );
});

test("MediaTransport fails closed on null or throwing E2EE worker and zeroes MEK on lkLoader failure", async () => {
  for (const workerFactory of [
    () => null,
    () => {
      throw new Error("worker boom");
    },
  ]) {
    let connected = false;
    const { room } = makeFakeRoom();
    const origConnect = room.connect.bind(room);
    room.connect = async (u, t) => {
      connected = true;
      await origConnect(u, t);
    };
    const transport = new LiveKitJsMediaTransport({
      lkLoader: async () => makeFakeLk({ e2eeSupported: true, room }),
      createWorker: workerFactory,
      createAudioContext: () => null,
      createAudioElement: () => null,
    });
    const mek = new Uint8Array(32).fill(0x5a);
    await assert.rejects(
      transport.connect({
        mode: "channel",
        accountKey: "acc1",
        channelId: "ch1",
        title: "Voice",
        serverUrl: "https://example.org",
        livekitUrl: "wss://example.org/lk",
        token: "tok",
        mek,
      }),
      /encryption worker/i,
    );
    assert.equal(connected, false);
    assert.equal(transport.getState().e2eeActive, false);
    assert.ok(transport.getState().e2eeBlockedReason);
    assert.ok(mek.every((b) => b === 0));
  }

  const loaderMek = new Uint8Array(32).fill(0x77);
  const tLoader = new LiveKitJsMediaTransport({
    lkLoader: async () => {
      throw new Error("dynamic import failed");
    },
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
  });
  await assert.rejects(
    tLoader.connect({
      mode: "channel",
      accountKey: "acc1",
      channelId: "ch1",
      title: "Voice",
      serverUrl: "https://example.org",
      livekitUrl: "wss://example.org/lk",
      token: "tok",
      mek: loaderMek,
    }),
    /dynamic import failed/,
  );
  assert.ok(loaderMek.every((b) => b === 0));
});

test("MediaTransport uses one shared AudioContext, deduplicates setSubscribed, and skips home CA proxy for federated calls", async () => {
  let ctxCreated = 0;
  let ctxClosed = 0;
  const fakeCtx = {
    state: "running",
    destination: {},
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    resume: async () => {},
    close: async () => {
      ctxClosed += 1;
    },
  } as unknown as AudioContext;

  const a1 = makeFakeTrack("a1", "audio");
  const a2 = makeFakeTrack("a2", "audio");
  const subCalls: string[] = [];
  const makePub = (id: string, track: MediaStreamTrack): LiveKitLikePublication => {
    const pub: LiveKitLikePublication = {
      kind: "audio",
      track: { mediaStreamTrack: track, kind: "audio" },
      isSubscribed: false,
      setSubscribed(val: boolean) {
        subCalls.push(`${id}:${val}`);
        pub.isSubscribed = val;
      },
    };
    return pub;
  };

  const remote1: LiveKitLikeParticipant = {
    identity: "p1",
    name: "One",
    trackPublications: new Map([["m1", makePub("m1", a1.track)]]),
  };
  const remote2: LiveKitLikeParticipant = {
    identity: "p2",
    name: "Two",
    trackPublications: new Map([["m2", makePub("m2", a2.track)]]),
  };

  const { room } = makeFakeRoom([remote1, remote2]);
  let proxyStarted = false;
  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () => makeFakeLk({ e2eeSupported: true, room }),
    proxyOps: {
      startWss: async () => {
        proxyStarted = true;
        return { proxy_id: "px-fed", local_ws_url: "ws://127.0.0.1:9999" };
      },
      stopWss: async () => {},
    },
    createWorker: makeFakeWorker,
    createAudioContext: () => {
      ctxCreated += 1;
      return fakeCtx;
    },
    createAudioElement: () => null,
  });

  const origMediaStream = (globalThis as any).MediaStream;
  (globalThis as any).MediaStream = class {
    tracks: MediaStreamTrack[];
    constructor(tracks: MediaStreamTrack[]) {
      this.tracks = tracks;
    }
  };
  try {
    await transport.connect({
      mode: "dm_call",
      accountKey: "acc1",
      channelId: "dm1",
      dmId: "dm1",
      callId: "c1",
      title: "Fed Call",
      serverUrl: "https://lan.local",
      caPem: "HOME-CA-PEM",
      livekitUrl: "wss://foreign.example/rtc",
      token: "t",
      mek: new Uint8Array(32).fill(1),
      isFederated: true,
    });
    assert.equal(proxyStarted, false, "Must not use home custom-CA proxy for federated host");
    assert.equal(ctxCreated, 1, "Must share a single AudioContext across remote participants");
    assert.deepEqual(subCalls, ["m1:true", "m2:true"]);

    // Subsequent syncs must NOT re-call setSubscribed when already matching.
    transport.setParticipantVolume("p1", 0.5);
    transport.setParticipantVolume("p2", 0.8);
    assert.deepEqual(subCalls, ["m1:true", "m2:true"]);

    await transport.disconnect();
    assert.equal(ctxClosed, 1);
  } finally {
    if (origMediaStream === undefined) delete (globalThis as any).MediaStream;
    else (globalThis as any).MediaStream = origMediaStream;
  }
});

test("MediaTransport cleans up tracks if startStream throws and ignores stale ended events", async () => {
  const first = makeFakeTrack("scr-first", "video");
  const second = makeFakeTrack("scr-second", "video");
  const bad = makeFakeTrack("scr-bad", "video");
  let nextStream = first;
  let shouldFailStartStream = false;

  const { room } = makeFakeRoom();
  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () => makeFakeLk({ e2eeSupported: true, room }),
    getDisplayMedia: async () => {
      const picked = nextStream;
      return {
        getVideoTracks: () => [picked.track],
        getAudioTracks: () => [],
        getTracks: () => [picked.track],
      } as unknown as MediaStream;
    },
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(3),
    roomApi: {
      startStream: async () => {
        if (shouldFailStartStream) throw new Error("stream quota exceeded");
      },
      stopStream: async () => {},
    },
  });

  assert.equal(await transport.startScreenShare(), true);
  assert.equal(transport.getState().screenSharing, true);

  // Switching to a second share succeeds and replaces first; stale ended on first must NOT stop second.
  nextStream = second;
  assert.equal(await transport.startScreenShare(), true);
  assert.equal(first.stopped(), true);
  first.fireEnded();
  assert.equal(transport.getState().screenSharing, true);
  assert.equal(second.stopped(), false);

  // If startStream throws for a new share, the new stream's tracks are stopped immediately.
  nextStream = bad;
  shouldFailStartStream = true;
  await assert.rejects(transport.startScreenShare(), /stream quota exceeded/);
  assert.equal(bad.stopped(), true);
  await transport.disconnect();
});

test("HotkeyService fails safe to muted on stop, dispose, error, mode switch, and rejects stale configure", async () => {
  const micEvents: string[] = [];
  let resolveSlow!: (v: any) => void;
  let listenerFn: ((ev: { payload: { action: string; pressed: boolean } }) => void) | null = null;
  let failConfigure = false;
  let holdConfigure = false;

  const svc = new HotkeyService({
    invokeFn: async (cmd) => {
      if (cmd === "hotkeys_configure") {
        if (failConfigure) throw new Error("portal denied");
        if (holdConfigure) {
          return await new Promise((resolve) => {
            resolveSlow = resolve;
          });
        }
        return { backend: "wayland-portal", active: true, ptt_binding: "F8", mute_binding: null, error: null } as any;
      }
      return { backend: "none", active: false, ptt_binding: null, mute_binding: null, error: null } as any;
    },
    listenFn: async (_ev, handler) => {
      listenerFn = handler;
      return () => {};
    },
    onPttMicChange: (enabled, pressed) => {
      micEvents.push(`${enabled}:${pressed}`);
    },
  });

  await svc.configure({ enabled: true, inputMode: "push_to_talk", pttBinding: "F8" });
  listenerFn!({ payload: { action: "ptt", pressed: true } });
  assert.equal(svc.isPttPressed(), true);

  // Mode switch out of PTT while held -> fail-safe mute
  await svc.configure({ enabled: true, inputMode: "voice_activity", pttBinding: "F8" });
  assert.equal(svc.isPttPressed(), false);
  assert.equal(micEvents.pop(), "false:false");

  // stop() while held -> fail-safe mute
  await svc.configure({ enabled: true, inputMode: "push_to_talk", pttBinding: "F8" });
  listenerFn!({ payload: { action: "ptt", pressed: true } });
  await svc.stop();
  assert.equal(svc.isPttPressed(), false);
  assert.equal(micEvents.pop(), "false:false");

  // configure() error while held -> fail-safe mute
  await svc.configure({ enabled: true, inputMode: "push_to_talk", pttBinding: "F8" });
  listenerFn!({ payload: { action: "ptt", pressed: true } });
  failConfigure = true;
  await svc.configure({ enabled: true, inputMode: "push_to_talk", pttBinding: "F9" });
  failConfigure = false;
  assert.equal(svc.isPttPressed(), false);
  assert.equal(micEvents.pop(), "false:false");

  // Stale in-flight configure() finishing after stop() must NOT overwrite status to active
  holdConfigure = true;
  const inflight = svc.configure({ enabled: true, inputMode: "push_to_talk", pttBinding: "F10" });
  await new Promise((r) => setTimeout(r, 0));
  await svc.stop();
  resolveSlow({ backend: "wayland-portal", active: true, ptt_binding: "F10", mute_binding: null, error: null });
  await inflight;
  assert.equal(svc.getStatus().active, false);

  // dispose() while held -> fail-safe mute
  holdConfigure = false;
  await svc.configure({ enabled: true, inputMode: "push_to_talk", pttBinding: "F8" });
  listenerFn!({ payload: { action: "ptt", pressed: true } });
  svc.dispose();
  assert.equal(svc.isPttPressed(), false);
  assert.equal(micEvents.pop(), "false:false");
});

test("SteamPresenceService normalizes URLs, discards stale polls, and checks sendActivity boolean return", async () => {
  assert.equal(
    isServerExcluded(
      { accountKey: "a2", serverUrl: "https://chat.example.org:443/api", connected: true },
      ["https://chat.example.org./"],
    ),
    true,
  );
  assert.equal(
    isServerExcluded(
      { accountKey: "a3", serverUrl: "http://lan.local:80/v1", connected: true },
      ["http://lan.local"],
    ),
    true,
  );
  assert.equal(
    isServerExcluded(
      { accountKey: "a4", serverUrl: "https://chat.example.org:8443", connected: true },
      ["https://chat.example.org"],
    ),
    false,
  );

  let resolvePoll!: (v: { app_id: number; title: string } | null) => void;
  let sendAttempts = 0;
  let acceptSend = false;
  const sentTitles: string[] = [];

  const svc = new SteamPresenceService({
    detectFn: () =>
      new Promise((resolve) => {
        resolvePoll = resolve;
      }),
    getAccounts: () => [
      { accountKey: "acc1", serverUrl: "https://main.example", connected: true },
    ],
    sendActivity: (_ak, act) => {
      sendAttempts += 1;
      if (!acceptSend) return false;
      sentTitles.push(act.title);
      return true;
    },
    setIntervalFn: () => 1 as unknown as ReturnType<typeof setInterval>,
    clearIntervalFn: () => {},
  });

  // Start slow poll, then hide app_id before it resolves -> stale poll must be discarded.
  svc.updateConfig({
    enabled: true,
    visibility: "friends_only",
    excludedServers: [],
    hiddenAppIds: [],
  });
  svc.updateConfig({
    enabled: true,
    visibility: "friends_only",
    excludedServers: [],
    hiddenAppIds: [570],
  });
  resolvePoll({ app_id: 570, title: "Dota 2" });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sendAttempts, 0);

  // When sendActivity returns false, account is NOT marked sent so next poll retries.
  const pollP1 = svc.pollOnce();
  resolvePoll({ app_id: 400, title: "Portal\r\nFake" });
  await pollP1;
  assert.equal(sendAttempts, 1);
  assert.equal(sentTitles.length, 0);

  acceptSend = true;
  const pollP2 = svc.pollOnce();
  resolvePoll({ app_id: 400, title: "Portal\r\nFake" });
  await pollP2;
  assert.equal(sendAttempts, 2);
  assert.deepEqual(sentTitles, ["Portal Fake"]);
  svc.dispose();
});

test("MediaTransport reflects RoomEvent.Reconnecting and RoomEvent.Reconnected in state", async () => {
  const { room, handlers } = makeFakeRoom();
  const lk: LiveKitLikeModule = {
    ...makeFakeLk({ e2eeSupported: true, room }),
    RoomEvent: {
      ...makeFakeLk({ e2eeSupported: true, room }).RoomEvent,
      Reconnecting: "reconnecting",
      Reconnected: "reconnected",
    },
  };
  const t = new LiveKitJsMediaTransport({
    lkLoader: async () => lk,
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
  });
  await t.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Voice",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(9),
  });
  assert.equal(t.getState().status, "connected");
  handlers.get("reconnecting")?.forEach((fn) => fn());
  assert.equal(t.getState().status, "reconnecting");
  handlers.get("reconnected")?.forEach((fn) => fn());
  assert.equal(t.getState().status, "connected");
  await t.disconnect();
});

function encodePcmS16LeBase64(samples: number[]): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(i * 2, samples[i], true);
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return globalThis.btoa(bin);
}

function makeFakeLoopbackCtx(track: MediaStreamTrack): {
  ctx: LoopbackAudioContext;
  startedSources: number[];
  getClosed: () => number;
  getLastChannels: () => Float32Array[];
} {
  let closed = 0;
  let lastChannels: Float32Array[] = [];
  const startedSources: number[] = [];
  const ctx: LoopbackAudioContext = {
    currentTime: 0,
    sampleRate: 48000,
    state: "running",
    createBuffer(channels: number, length: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      lastChannels = data;
      return {
        copyToChannel(src: Float32Array, ch: number) {
          data[ch].set(src);
        },
        getChannelData(ch: number) {
          return data[ch];
        },
      };
    },
    createBufferSource() {
      return {
        buffer: null,
        connect() {},
        disconnect() {},
        start(when?: number) {
          startedSources.push(when ?? 0);
        },
        stop() {},
        onended: null,
      };
    },
    createMediaStreamDestination() {
      return {
        stream: {
          getAudioTracks: () => [track],
        },
        disconnect() {},
      };
    },
    async resume() {},
    async close() {
      closed += 1;
    },
  };
  return {
    ctx,
    startedSources,
    getClosed: () => closed,
    getLastChannels: () => lastChannels,
  };
}

test("pcmS16LeBase64ToFloat32 converts little-endian s16le samples and clamps bounds", () => {
  assert.equal(pcmS16LeBase64ToFloat32("").length, 0);

  const b64 = encodePcmS16LeBase64([-32768, -16384, 0, 16384, 32767]);
  const out = pcmS16LeBase64ToFloat32(b64);
  assert.equal(out.length, 5);
  assert.equal(out[0], -1);
  assert.ok(Math.abs(out[1] - -0.5) < 1e-4);
  assert.equal(out[2], 0);
  assert.ok(Math.abs(out[3] - 0.5) < 1e-4);
  assert.equal(out[4], 1);
  assert.ok(out.every((v) => v >= -1 && v <= 1));

  // Trailing odd byte is safely ignored
  const oddB64 = globalThis.btoa(String.fromCharCode(0x00, 0x00, 0xff));
  assert.equal(pcmS16LeBase64ToFloat32(oddB64).length, 1);
});

test("NativeRustMediaTransport fails closed on invalid MEK or non-E2EE connect response and zeroes MEK", async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  let connectRes = {
    connected: true,
    e2ee_enabled: false,
    backend: "livekit-ffi",
    session_id: "s1",
    error: null as string | null,
  };
  let seenMekB64 = "";

  const transport = new NativeRustMediaTransport({
    invokeFn: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ cmd, args });
      if (cmd === "media_native_connect") {
        const params = (args?.params ?? {}) as { mek_b64?: string };
        seenMekB64 = params.mek_b64 ?? "";
        return connectRes as unknown as T;
      }
      return undefined as unknown as T;
    },
  });

  // Invalid MEK -> fails closed before invoking connect
  const badMek = new Uint8Array(16).fill(0x33);
  await assert.rejects(
    transport.connect({
      mode: "channel",
      accountKey: "acc1",
      channelId: "ch1",
      title: "Voice",
      serverUrl: "https://example.org",
      livekitUrl: "wss://lk.example.org",
      token: "tok",
      mek: badMek,
    }),
    /32-byte SFrame MEK/i,
  );
  assert.equal(calls.length, 0);
  assert.ok(badMek.every((b) => b === 0));
  assert.equal(transport.getState().e2eeActive, false);

  // e2ee_enabled: false -> disconnects and throws, zeroes MEK
  const nonE2eeMek = new Uint8Array(32).fill(0x44);
  await assert.rejects(
    transport.connect({
      mode: "channel",
      accountKey: "acc1",
      channelId: "ch1",
      title: "Voice",
      serverUrl: "https://example.org",
      livekitUrl: "wss://lk.example.org",
      token: "tok",
      mek: nonE2eeMek,
    }),
    /SFrame E2EE/i,
  );
  assert.ok(nonE2eeMek.every((b) => b === 0));
  assert.ok(calls.some((c) => c.cmd === "media_native_disconnect"));
  assert.equal(transport.getState().status, "error");
  assert.equal(transport.getState().e2eeActive, false);

  // Valid E2EE connect succeeds and zeroes caller MEK
  calls.length = 0;
  connectRes = {
    connected: true,
    e2ee_enabled: true,
    backend: "livekit-ffi",
    session_id: "s2",
    error: null,
  };
  const validMek = new Uint8Array(32).fill(0xab);
  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Voice",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org",
    token: "tok",
    mek: validMek,
  });
  assert.equal(transport.getState().status, "connected");
  assert.equal(transport.getState().e2eeActive, true);
  assert.ok(validMek.every((b) => b === 0));
  assert.ok(seenMekB64.length > 0);

  await transport.setMicEnabled(false);
  await transport.setCamEnabled(true);
  assert.deepEqual(
    calls.slice(1).map((c) => c.cmd),
    ["media_native_set_mic", "media_native_set_cam"],
  );

  // disconnect always stops app audio capture and disconnects native media
  calls.length = 0;
  await transport.disconnect();
  assert.deepEqual(
    calls.map((c) => c.cmd),
    ["media_stop_app_audio_capture", "media_native_disconnect"],
  );
  assert.equal(transport.getState().status, "idle");
});

test("NativeRustMediaTransport.updateSFrameKey validates 32-byte key and invokes media_native_update_sframe_key", async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const transport = new NativeRustMediaTransport({
    invokeFn: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ cmd, args });
      return undefined as unknown as T;
    },
  });

  const shortKey = new Uint8Array(8).fill(0x11);
  await assert.rejects(transport.updateSFrameKey(shortKey), /Invalid 32-byte SFrame MEK/i);
  assert.ok(shortKey.every((b) => b === 0));
  assert.equal(calls.length, 0);

  const goodKey = new Uint8Array(32).fill(0x22);
  await transport.updateSFrameKey(goodKey);
  assert.ok(goodKey.every((b) => b === 0));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "media_native_update_sframe_key");
  const mekB64 = calls[0].args?.mekB64;
  assert.equal(typeof mekB64, "string");
  assert.equal(globalThis.atob(mekB64 as string).length, 32);
});

test("AppAudioLoopbackTrack streams PCM chunks, bounds drift/queue, and cleans up on stop and error", async () => {
  const trackFake = makeFakeTrack("lb-audio", "audio");
  const ctxMock = makeFakeLoopbackCtx(trackFake.track);
  const invokes: string[] = [];
  let listener: ((ev: { payload: AppAudioPcmPayload }) => void) | null = null;
  let unlistened = 0;
  let startResult = true;

  const loopback = new AppAudioLoopbackTrack({
    invokeFn: async <T>(cmd: string): Promise<T> => {
      invokes.push(cmd);
      if (cmd === "media_start_app_audio_capture") {
        return startResult as unknown as T;
      }
      return undefined as unknown as T;
    },
    listenFn: async <T>(event: string, handler: (ev: { payload: T }) => void) => {
      assert.equal(event, APP_AUDIO_PCM_EVENT);
      listener = handler as (ev: { payload: AppAudioPcmPayload }) => void;
      return () => {
        unlistened += 1;
        listener = null;
      };
    },
    createAudioContext: () => ctxMock.ctx,
  });

  const track = await loopback.start("app-42");
  assert.equal(track, trackFake.track);
  assert.deepEqual(invokes, ["media_start_app_audio_capture"]);
  assert.ok(listener);

  // Valid stereo chunk matching target_id
  const stereo = encodePcmS16LeBase64([16384, -16384, 0, 32767]);
  listener!({
    payload: {
      target_id: "app-42",
      sample_rate: 48000,
      channels: 2,
      pcm_s16le_b64: stereo,
    },
  });
  assert.equal(ctxMock.startedSources.length, 1);
  assert.equal(ctxMock.getLastChannels().length, 2);
  assert.ok(Math.abs(ctxMock.getLastChannels()[0][0] - 0.5) < 1e-4);
  assert.ok(Math.abs(ctxMock.getLastChannels()[1][0] - -0.5) < 1e-4);

  // Mismatched target_id is ignored
  listener!({
    payload: {
      target_id: "other-app",
      sample_rate: 48000,
      channels: 2,
      pcm_s16le_b64: stereo,
    },
  });
  assert.equal(ctxMock.startedSources.length, 1);

  // Flood chunks -> bounded queue drops excess to keep latency low
  for (let i = 0; i < 30; i++) {
    listener!({
      payload: {
        target_id: "app-42",
        sample_rate: 48000,
        channels: 1,
        pcm_s16le_b64: encodePcmS16LeBase64(new Array(2400).fill(100)), // 50ms each
      },
    });
  }
  assert.ok(loopback.getDroppedChunks() > 0);
  assert.ok(ctxMock.startedSources.length <= 16);

  await loopback.stop();
  assert.equal(unlistened, 1);
  assert.equal(trackFake.stopped(), true);
  assert.equal(ctxMock.getClosed(), 1);
  assert.deepEqual(invokes, ["media_start_app_audio_capture", "media_stop_app_audio_capture"]);

  // Error path: startAppAudioCapture returns false -> tears down & invokes media_stop_app_audio_capture
  invokes.length = 0;
  startResult = false;
  const trackErr = makeFakeTrack("lb-err", "audio");
  const ctxErr = makeFakeLoopbackCtx(trackErr.track);
  const failing = new AppAudioLoopbackTrack({
    invokeFn: async <T>(cmd: string): Promise<T> => {
      invokes.push(cmd);
      if (cmd === "media_start_app_audio_capture") return false as unknown as T;
      return undefined as unknown as T;
    },
    listenFn: async () => () => {
      unlistened += 1;
    },
    createAudioContext: () => ctxErr.ctx,
  });
  await assert.rejects(failing.start("app-bad"), /did not start/i);
  assert.equal(trackErr.stopped(), true);
  assert.equal(ctxErr.getClosed(), 1);
  assert.deepEqual(invokes, ["media_start_app_audio_capture", "media_stop_app_audio_capture"]);
});

test("LiveKitJsMediaTransport attaches app audio loopback, degrades to video-only on error, and cleans up on stop/disconnect", async () => {
  setPreferredAppAudioTargetId(null);
  const videoFake = makeFakeTrack("scr-v", "video");
  const appAudioFake = makeFakeTrack("scr-a", "audio");
  const { room, calls } = makeFakeRoom();
  let loopbackStops = 0;
  let globalStops = 0;
  let shouldFailLoopback = false;

  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () => makeFakeLk({ e2eeSupported: true, room }),
    getDisplayMedia: async () =>
      ({
        getVideoTracks: () => [videoFake.track],
        getAudioTracks: () => [],
        getTracks: () => [videoFake.track],
      }) as unknown as MediaStream,
    createAppAudioLoopback: () => ({
      async start(targetId: string | null) {
        assert.equal(targetId, "game-123");
        if (shouldFailLoopback) throw new Error("pipewire denied");
        return appAudioFake.track;
      },
      async stop() {
        loopbackStops += 1;
        appAudioFake.track.stop();
      },
    }),
    stopAppAudioCapture: async () => {
      globalStops += 1;
    },
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Stream",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(9),
  });

  // Successful app audio attach publishes both video and screen_share_audio
  const ok = await transport.startScreenShare({ preset: "720p30", appAudioTargetId: "game-123" });
  assert.equal(ok, true);
  assert.ok(calls.includes("publish:screen_share"));
  assert.ok(calls.includes("publish:screen_share_audio"));

  // stopScreenShare tears down loopback and invokes stopAppAudioCapture
  await transport.stopScreenShare();
  assert.equal(loopbackStops, 1);
  assert.ok(globalStops >= 1);
  assert.equal(appAudioFake.stopped(), true);

  // If loopback fails, screen share falls back cleanly to video-only
  calls.length = 0;
  shouldFailLoopback = true;
  const okFallback = await transport.startScreenShare({
    preset: "720p30",
    appAudioTargetId: "game-123",
  });
  assert.equal(okFallback, true);
  assert.ok(calls.includes("publish:screen_share"));
  assert.ok(!calls.includes("publish:screen_share_audio"));

  // disconnect also calls stopAppAudioCapture safely
  const beforeDisconnectStops = globalStops;
  await transport.disconnect();
  assert.ok(globalStops > beforeDisconnectStops);
});

test("MediaTransport enables SFrame E2EE before room.connect and emits connecting immediately in joinVideoChannel", async () => {
  const { room, calls } = makeFakeRoom();
  const statuses: string[] = [];
  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () => makeFakeLk({ e2eeSupported: true, room }),
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
  });
  transport.onStateChange((st) => statuses.push(st.status));

  let resolveJoin!: (v: any) => void;
  const fakeAcc = {
    accountKey: "acc1",
    payload: { server_url: "https://example.org", ca_pem: null },
    client: {
      joinChannel: () =>
        new Promise((resolve) => {
          resolveJoin = resolve;
        }),
      leaveChannel: async () => {},
      startStream: async () => {},
      stopStream: async () => {},
    },
  } as any;

  const joinPromise = transport.joinVideoChannel(fakeAcc, "ch-lounge", "Lounge");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(statuses[0], "connecting");
  assert.equal(transport.getState().status, "connecting");

  resolveJoin({
    livekit_url: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(0x21),
  });
  await joinPromise;

  const e2eeIdx = calls.indexOf("e2ee:true");
  const connectIdx = calls.findIndex((c) => c.startsWith("connect:"));
  assert.ok(e2eeIdx >= 0 && connectIdx >= 0, "Expected both e2ee:true and connect");
  assert.ok(e2eeIdx < connectIdx, `Expected setE2EEEnabled(true) before connect, got ${calls.join(", ")}`);
  assert.equal(transport.getState().status, "connected");
  await transport.disconnect();

  // Failure during joinChannel transitions state to error (not silent idle)
  const failingAcc = {
    ...fakeAcc,
    client: {
      ...fakeAcc.client,
      joinChannel: async () => {
        throw new Error("LiveKit unavailable");
      },
    },
  } as any;
  await assert.rejects(() => transport.joinVideoChannel(failingAcc, "ch-lounge", "Lounge"), /LiveKit unavailable/);
  assert.equal(transport.getState().status, "error");
  assert.match(transport.getState().error ?? "", /LiveKit unavailable/);
});

test("MediaTransport keeps call connected when initial mic or camera capture throws", async () => {
  const { room } = makeFakeRoom();
  room.localParticipant.setMicrophoneEnabled = async (enabled: boolean) => {
    if (enabled) {
      const err = new Error("No mic device");
      err.name = "NotFoundError";
      throw err;
    }
  };
  room.localParticipant.setCameraEnabled = async (enabled: boolean) => {
    if (enabled) {
      const err = new Error("Camera busy");
      err.name = "NotFoundError";
      throw err;
    }
  };

  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () => makeFakeLk({ e2eeSupported: true, room }),
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(0x55),
    startWithVideo: true,
    startMicEnabled: true,
  });

  const st = transport.getState();
  assert.equal(st.status, "connected");
  assert.equal(st.e2eeActive, true);
  assert.equal(st.micEnabled, false);
  assert.equal(st.camEnabled, false);
  assert.match(st.error ?? "", /Microphone unavailable/);
  assert.match(st.error ?? "", /Camera unavailable/);
  await transport.disconnect();
});

test("Unexpected Disconnected in channel mode moves to error and calls leaveChannel; explicit disconnect moves to idle", async () => {
  const { room, handlers } = makeFakeRoom();
  const leaveCalls: string[] = [];
  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () => makeFakeLk({ e2eeSupported: true, room }),
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch-drop",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(0x33),
    roomApi: {
      leaveChannel: async (cid) => {
        leaveCalls.push(cid);
      },
    },
  });

  for (const fn of handlers.get("disconnected") ?? []) {
    fn();
  }
  await new Promise((r) => setTimeout(r, 10));

  const droppedState = transport.getState();
  assert.equal(droppedState.status, "error");
  assert.equal(droppedState.mode, "channel");
  assert.equal(droppedState.channelId, "ch-drop");
  assert.match(droppedState.error ?? "", /dropped/i);
  assert.deepEqual(leaveCalls, ["ch-drop"]);

  // Explicit disconnect resets cleanly to idle
  await transport.disconnect();
  assert.equal(transport.getState().status, "idle");
});

test("Desktop UI regressions: toast-bar fixed overlay, floating VoiceDock hidden on desktop, VoiceDock has camera toggle", () => {
  const srcRoot = path.resolve(import.meta.dirname, "../src");
  const appTsx = fs.readFileSync(path.join(srcRoot, "App.tsx"), "utf8");
  const stylesCss = fs.readFileSync(path.join(srcRoot, "styles.css"), "utf8");
  const voiceDockTsx = fs.readFileSync(path.join(srcRoot, "components/VoiceDock.tsx"), "utf8");
  const inspectorTsx = fs.readFileSync(path.join(srcRoot, "components/InspectorDrawer.tsx"), "utf8");

  assert.match(appTsx, /className="toast-bar"/);
  assert.doesNotMatch(appTsx, /className="toast"/);
  assert.match(stylesCss, /\.toast,\s*\.toast-bar\s*\{[\s\S]*?position:\s*fixed;/);
  assert.match(stylesCss, /\.voice-dock\.mobile-floating-voice-dock\s*\{\s*display:\s*none;\s*\}/);
  assert.match(stylesCss, /grid-template-rows:\s*minmax\(0,\s*1fr\);/);
  assert.match(voiceDockTsx, /onToggleCam/);
  assert.match(voiceDockTsx, /IconVideo/);
  assert.match(inspectorTsx, /m\.userId\.toLowerCase\(\)\s*!==\s*account\.payload\.user_id\.toLowerCase\(\)/);
});

test("MediaTransport passes singlePeerConnection: false, preserves real connect error over synchronous Disconnected, and releases channel seat", async () => {
  const { room, handlers } = makeFakeRoom();
  let capturedOpts: Record<string, unknown> | undefined;
  const leaveCalls: string[] = [];

  room.connect = async () => {
    // Mirror CoreRoom.connect() failAttempt: emits Disconnected before rejecting.
    for (const fn of handlers.get("disconnected") ?? []) {
      fn();
    }
    throw new Error("could not establish signal connection: Websocket closed");
  };

  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () =>
      makeFakeLk({
        e2eeSupported: true,
        room,
        onRoomOptions: (opts) => {
          capturedOpts = opts;
        },
      }),
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
  });

  await assert.rejects(
    () =>
      transport.connect({
        mode: "channel",
        accountKey: "acc1",
        channelId: "ch-fail",
        title: "Lounge",
        serverUrl: "https://family.example.org",
        livekitUrl: "wss://family.example.org/livekit?access_token=should-strip",
        token: "tok",
        mek: new Uint8Array(32).fill(0x44),
        roomApi: {
          leaveChannel: async (cid) => {
            leaveCalls.push(cid);
          },
        },
      }),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /could not establish signal connection: Websocket closed/);
      assert.match(msg, /wss:\/\/family\.example\.org\/livekit/);
      assert.doesNotMatch(msg, /should-strip/);
      assert.doesNotMatch(msg, /dropped/i);
      return true;
    },
  );

  assert.equal(capturedOpts?.singlePeerConnection, false);
  assert.equal(capturedOpts?.adaptiveStream, false);
  assert.equal(capturedOpts?.dynacast, false);
  assert.deepEqual(capturedOpts?.publishDefaults, {
    simulcast: false,
    backupCodec: false,
    videoCodec: "vp8",
    dtx: false,
    red: false,
  });
  const st = transport.getState();
  assert.equal(st.status, "error");
  assert.match(st.error ?? "", /could not establish signal connection: Websocket closed/);
  assert.doesNotMatch(st.error ?? "", /dropped/i);
  assert.deepEqual(leaveCalls, ["ch-fail"]);
});

test("formatMediaConnectError surfaces loopback LiveKit URL mismatch and media port hints", () => {
  const loopbackMsg = formatMediaConnectError(
    new Error("could not establish signal connection: Websocket error"),
    {
      serverUrl: "https://family.example.org",
      livekitUrl: "wss://localhost/livekit?access_token=secret",
    },
  );
  assert.match(loopbackMsg, /CAMPFIRE_LIVEKIT_PUBLIC_URL/);
  assert.match(loopbackMsg, /wss:\/\/localhost\/livekit/);
  assert.match(loopbackMsg, /https:\/\/family\.example\.org/);
  assert.doesNotMatch(loopbackMsg, /secret/);

  const pcMsg = formatMediaConnectError(new Error("could not establish pc connection"), {
    serverUrl: "https://family.example.org",
    livekitUrl: "wss://family.example.org/livekit",
  });
  assert.match(pcMsg, /7882\/udp/);
  assert.match(pcMsg, /7881\/tcp/);
  assert.match(pcMsg, /rtc\.use_external_ip/);
});

test("LiveKitJsMediaTransport keeps local videoTrack across transient reconnecting/empty publications", async () => {
  const { room, handlers } = makeFakeRoom();
  const fakeCamTrack = {
    kind: "video",
    readyState: "live",
    stop: () => {},
  } as unknown as MediaStreamTrack;
  const camPub: LiveKitLikePublication = {
    kind: "video",
    source: "camera",
    track: { kind: "video", mediaStreamTrack: fakeCamTrack },
  };
  room.localParticipant.setCameraEnabled = async (enabled: boolean) => {
    room.localParticipant.isCameraEnabled = enabled;
    if (enabled) {
      room.localParticipant.trackPublications.set("cam", camPub);
    } else {
      room.localParticipant.trackPublications.delete("cam");
    }
  };

  let capturedOpts: Record<string, unknown> | undefined;
  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () =>
      makeFakeLk({
        e2eeSupported: true,
        room,
        onRoomOptions: (opts) => {
          capturedOpts = opts;
        },
      }),
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch-cam",
    title: "Lounge",
    serverUrl: "https://family.example.org",
    livekitUrl: "wss://family.example.org/livekit",
    token: "tok",
    mek: new Uint8Array(32).fill(0x55),
    startMicEnabled: false,
    startWithVideo: true,
  });

  assert.equal(capturedOpts?.adaptiveStream, false);
  assert.equal(capturedOpts?.dynacast, false);
  assert.equal(capturedOpts?.singlePeerConnection, false);
  assert.deepEqual(capturedOpts?.publishDefaults, {
    simulcast: false,
    backupCodec: false,
    videoCodec: "vp8",
    dtx: false,
    red: false,
  });

  const initialLocal = transport.getState().participants.find((p) => p.isLocal);
  assert.equal(initialLocal?.camEnabled, true);
  assert.equal(initialLocal?.videoTrack, fakeCamTrack);

  // Simulate transient reconnect clearing publications while the live track is still active.
  room.localParticipant.trackPublications.clear();
  for (const fn of handlers.get("reconnecting") ?? []) fn();
  for (const fn of handlers.get("localTrackUnpublished") ?? []) fn(camPub);

  const reconnectingState = transport.getState();
  assert.equal(reconnectingState.status, "reconnecting");
  const reconnLocal = reconnectingState.participants.find((p) => p.isLocal);
  assert.equal(reconnLocal?.camEnabled, true);
  assert.equal(reconnLocal?.videoTrack, fakeCamTrack);

  // Disabling the camera clears the cached local video track immediately.
  await transport.setCamEnabled(false);
  const offLocal = transport.getState().participants.find((p) => p.isLocal);
  assert.equal(offLocal?.camEnabled, false);
  assert.equal(offLocal?.videoTrack, null);

  await transport.disconnect();
});

test("mediaStatus helpers surface reconnecting alongside E2EE and never show ok tone while reconnecting", () => {
  const reconn = getMediaHeaderStatus({
    status: "reconnecting",
    e2eeActive: true,
    e2eeBlockedReason: null,
  });
  assert.equal(reconn.showE2eePill, true);
  assert.equal(reconn.showBlockedPill, false);
  assert.deepEqual(reconn.connectionPill, {
    label: "Reconnecting…",
    tone: "warning",
  });

  const conn = getMediaHeaderStatus({
    status: "connected",
    e2eeActive: true,
    e2eeBlockedReason: null,
  });
  assert.equal(conn.showE2eePill, true);
  assert.equal(conn.showBlockedPill, false);
  assert.equal(conn.connectionPill, null);

  const errNoBlock = getMediaHeaderStatus({
    status: "error",
    e2eeActive: false,
    e2eeBlockedReason: null,
  });
  assert.equal(errNoBlock.showE2eePill, false);
  assert.equal(errNoBlock.showBlockedPill, false);
  assert.deepEqual(errNoBlock.connectionPill, {
    label: "Call Error",
    tone: "danger",
  });

  const blocked = getMediaHeaderStatus({
    status: "error",
    e2eeActive: false,
    e2eeBlockedReason: "Missing key",
  });
  assert.equal(blocked.showBlockedPill, true);
  assert.equal(blocked.connectionPill, null);

  assert.deepEqual(
    getVoiceDockStatus({
      status: "reconnecting",
      e2eeActive: true,
      e2eeBlockedReason: null,
    }),
    { text: "Reconnecting…", tone: "warning" },
  );
  assert.deepEqual(
    getVoiceDockStatus({
      status: "connected",
      e2eeActive: true,
      e2eeBlockedReason: null,
    }),
    { text: "Encrypted Call", tone: "ok" },
  );
});

test("MediaTransport reconciles status via Connected and ConnectionStateChanged while ignoring signalReconnecting", async () => {
  const { room, handlers } = makeFakeRoom();
  const lk: LiveKitLikeModule = {
    ...makeFakeLk({ e2eeSupported: true, room }),
    RoomEvent: {
      ...makeFakeLk({ e2eeSupported: true, room }).RoomEvent,
      Connected: "connected",
      Reconnecting: "reconnecting",
      Reconnected: "reconnected",
      ConnectionStateChanged: "connectionStateChanged",
    },
  };
  const t = new LiveKitJsMediaTransport({
    lkLoader: async () => lk,
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
  });
  await t.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(7),
  });
  assert.equal(t.getState().status, "connected");

  // Silent signal-only reconnect should not flip UI status to reconnecting.
  handlers.get("connectionStateChanged")?.forEach((fn) => fn("signalReconnecting"));
  assert.equal(t.getState().status, "connected");

  // ConnectionStateChanged reconnecting -> connected recovers cleanly.
  handlers.get("connectionStateChanged")?.forEach((fn) => fn("reconnecting"));
  assert.equal(t.getState().status, "reconnecting");
  handlers.get("connectionStateChanged")?.forEach((fn) => fn("connected"));
  assert.equal(t.getState().status, "connected");

  // RoomEvent.Connected recovers even if RoomEvent.Reconnected was missed.
  handlers.get("reconnecting")?.forEach((fn) => fn());
  assert.equal(t.getState().status, "reconnecting");
  handlers.get("connected")?.forEach((fn) => fn());
  assert.equal(t.getState().status, "connected");

  await t.disconnect();
});

test("MediaTransport preserves reconnecting status if room.state is reconnecting when connect finalizes", async () => {
  const { room } = makeFakeRoom();
  const origSetMic = room.localParticipant.setMicrophoneEnabled;
  room.localParticipant.setMicrophoneEnabled = async (enabled, opts) => {
    room.state = "reconnecting";
    return origSetMic.call(room.localParticipant, enabled, opts);
  };
  const lk = makeFakeLk({ e2eeSupported: true, room });
  const t = new LiveKitJsMediaTransport({
    lkLoader: async () => lk,
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
  });
  await t.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(8),
  });
  assert.equal(t.getState().status, "reconnecting");
  assert.equal(t.getState().e2eeActive, true);
  await t.disconnect();
});

test("MediaTransport.prewarm caches lkLoader, getPlatform, and warms WebRTC once", async () => {
  let lkLoads = 0;
  let platformCalls = 0;
  let warmWebRtcCalls = 0;
  const { room } = makeFakeRoom();
  const t = new LiveKitJsMediaTransport({
    lkLoader: async () => {
      lkLoads += 1;
      return makeFakeLk({ e2eeSupported: true, room });
    },
    getPlatform: async () => {
      platformCalls += 1;
      return "linux";
    },
    getNativeAudioStatus: async () => null,
    warmWebRtc: () => {
      warmWebRtcCalls += 1;
    },
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
  });
  t.prewarm();
  t.prewarm();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(lkLoads, 1);
  assert.equal(platformCalls, 1);
  assert.equal(warmWebRtcCalls, 1);

  await t.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(5),
  });
  assert.equal(lkLoads, 1);
  assert.equal(platformCalls, 1);
  await t.disconnect();
});

test("MediaTransport warms mic before connect (never on relayOnly), stops before setMicrophoneEnabled, and retries once on pc timeout", async () => {
  const order: string[] = [];
  const connectOptsSeen: Array<Record<string, unknown> | undefined> = [];
  let warmCalls = 0;
  let attempt = 0;
  const { room } = makeFakeRoom();
  room.connect = async (_u, _t, opts) => {
    attempt += 1;
    connectOptsSeen.push(opts);
    order.push(`room.connect#${attempt}`);
    if (attempt === 1) {
      throw new Error("could not establish pc connection");
    }
  };
  room.localParticipant.setMicrophoneEnabled = async () => {
    order.push("setMicrophoneEnabled");
  };

  const t = new LiveKitJsMediaTransport({
    lkLoader: async () => makeFakeLk({ e2eeSupported: true, room }),
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
    warmMicCapture: async () => {
      warmCalls += 1;
      order.push("warmMic.start");
      return {
        getTracks: () => [
          {
            stop: () => {
              order.push("warmMic.stop");
            },
          },
        ],
      } as unknown as MediaStream;
    },
  });

  await t.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(6),
    startMicEnabled: true,
  });

  assert.equal(warmCalls, 1);
  assert.deepEqual(order, [
    "warmMic.start",
    "room.connect#1",
    "room.connect#2",
    "warmMic.stop",
    "setMicrophoneEnabled",
  ]);
  assert.equal(connectOptsSeen[0]?.peerConnectionTimeout, 22_000);
  assert.equal(connectOptsSeen[0]?.maxRetries, 2);
  assert.equal(connectOptsSeen[1]?.peerConnectionTimeout, 15_000);
  await t.disconnect();

  // Relay-only calls must NEVER invoke warmMicCapture (protect client IP).
  await t.connect({
    mode: "dm_call",
    accountKey: "acc1",
    channelId: "dm1",
    dmId: "dm1",
    callId: "c1",
    title: "Relayed",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(7),
    startMicEnabled: true,
    relayOnly: true,
    relayIceServers: [{ urls: ["turn:turn.example.org:3478"], username: "u", credential: "p" }],
  });
  assert.equal(warmCalls, 1);
  await t.disconnect();
});

test("joinVideoChannel enters connecting before ensureCek resolves and accountManager pre-hydrates video/campfire CEKs", async () => {
  const { room } = makeFakeRoom();
  const statusHistory: string[] = [];
  let releaseCek: (() => void) | null = null;
  let statusAtCekEntry = "";

  const t = new LiveKitJsMediaTransport({
    lkLoader: async () => makeFakeLk({ e2eeSupported: true, room }),
    createWorker: makeFakeWorker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
    warmWebRtc: () => {},
  });
  t.onStateChange((s) => statusHistory.push(s.status));

  const fakeAcc = {
    accountKey: "acc1",
    payload: { server_url: "https://example.org", ca_pem: null },
    client: {
      joinChannel: async () => ({
        livekit_url: "wss://example.org/lk",
        token: "tok",
        mek: new Uint8Array(32).fill(4),
      }),
      leaveChannel: async () => {},
      startStream: async () => {},
      stopStream: async () => {},
    },
  } as any;

  const joinP = t.joinVideoChannel(fakeAcc, "ch-vid", "Lounge", {
    ensureCek: async () => {
      statusAtCekEntry = t.getState().status;
      await new Promise<void>((resolve) => {
        releaseCek = resolve;
      });
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(statusAtCekEntry, "connecting");
  assert.equal(statusHistory[0], "connecting");
  releaseCek!();
  await joinP;
  assert.equal(t.getState().status, "connected");
  await t.disconnect();

  const accMgrPath = path.resolve(import.meta.dirname, "../src/services/accountManager.ts");
  const accMgrSrc = fs.readFileSync(accMgrPath, "utf8");
  assert.match(
    accMgrSrc,
    /ch\.type !== "text" && ch\.type !== "video" && ch\.type !== "campfire"/,
  );
  assert.match(accMgrSrc, /!initialFetchOk \|\| serverEpoch > initialKnownEpoch/);
});
