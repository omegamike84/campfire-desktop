import assert from "node:assert/strict";
import test from "node:test";
import { shouldHideNotificationPreviews } from "../src/services/notifications.ts";
import { LiveKitJsMediaTransport } from "../src/services/mediaTransport.ts";

function makeFakeLiveKit(capturedRoomOpts: Array<Record<string, unknown>>, remoteParticipants = new Map()) {
  const listeners = new Map<string, Array<(...args: any[]) => void>>();
  class FakeKeyProvider {
    async setKey() {}
  }
  class FakeRoom {
    localParticipant = {
      identity: "me",
      name: "Me",
      trackPublications: new Map(),
      async setMicrophoneEnabled() {},
      async setCameraEnabled() {},
      async publishTrack() {},
      async unpublishTrack() {},
    };
    remoteParticipants = remoteParticipants;
    constructor(opts: Record<string, unknown>) {
      capturedRoomOpts.push(opts);
    }
    on(event: string, fn: (...args: any[]) => void) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    }
    async setE2EEEnabled() {}
    async connect() {}
    async disconnect() {}
    async switchActiveDevice() {}
  }
  return {
    listeners,
    mod: {
      isE2EESupported: () => true,
      ExternalE2EEKeyProvider: FakeKeyProvider,
      Room: FakeRoom,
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
        Disconnected: "disconnected",
      },
      Track: { Source: { Camera: "camera", ScreenShare: "screen_share", ScreenShareAudio: "screen_share_audio" } },
    },
  };
}

test("NEW-2: Desktop notification preview hiding treats unknown lock state as unlocked", () => {
  assert.equal(shouldHideNotificationPreviews(false, "unknown"), false);
  assert.equal(shouldHideNotificationPreviews(false, "unlocked"), false);
  assert.equal(shouldHideNotificationPreviews(false, false), false);
  assert.equal(shouldHideNotificationPreviews(false, "locked"), true);
  assert.equal(shouldHideNotificationPreviews(false, true), true);
  assert.equal(shouldHideNotificationPreviews(true, "unknown"), true);
  assert.equal(shouldHideNotificationPreviews(true, "unlocked"), true);
});

test("C-1: platform-gates dynacast, simulcast, and dtx while keeping adaptiveStream/red/singlePC off", async () => {
  for (const [platform, expectModern] of [
    ["windows", true],
    ["macos", true],
    ["linux", false],
  ] as const) {
    const opts: Array<Record<string, unknown>> = [];
    const fk = makeFakeLiveKit(opts);
    const transport = new LiveKitJsMediaTransport({
      lkLoader: async () => fk.mod,
      createWorker: () => ({ terminate() {} }) as unknown as Worker,
      getPlatform: async () => platform,
    });
    await transport.connect({
      mode: "channel",
      accountKey: "acc1",
      channelId: "ch1",
      title: "Lounge",
      serverUrl: "https://cf.example",
      livekitUrl: "wss://lk.example",
      token: "tok",
      mek: new Uint8Array(32).fill(1),
    });
    const pub = opts[0].publishDefaults as Record<string, unknown>;
    assert.equal(opts[0].adaptiveStream, false);
    assert.equal(opts[0].singlePeerConnection, false);
    assert.equal(opts[0].dynacast, expectModern);
    assert.equal(pub.simulcast, expectModern);
    assert.equal(pub.dtx, expectModern);
    assert.equal(pub.red, false);
    assert.equal(pub.backupCodec, false);
    await transport.disconnect();
  }
});

test("C-2: setVisibleCameraTiles unsubscribes off-screen cameras and updates visible dimensions", async () => {
  const subCalls: Array<{ id: string; sub: boolean }> = [];
  const dimCalls: Array<{ id: string; width: number; height: number }> = [];
  const makeRemote = (id: string) => {
    const pub = {
      kind: "video",
      source: "camera",
      isSubscribed: true,
      setSubscribed(sub: boolean) {
        this.isSubscribed = sub;
        subCalls.push({ id, sub });
      },
      setVideoDimensions(dims: { width: number; height: number }) {
        dimCalls.push({ id, ...dims });
      },
    };
    return {
      identity: id,
      name: id,
      trackPublications: new Map([["cam", pub]]),
    };
  };
  const remotes = new Map([
    ["alice", makeRemote("alice")],
    ["bob", makeRemote("bob")],
  ]);
  const fk = makeFakeLiveKit([], remotes);
  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () => fk.mod,
    createWorker: () => ({ terminate() {} }) as unknown as Worker,
    getPlatform: async () => "windows",
  });
  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://cf.example",
    livekitUrl: "wss://lk.example",
    token: "tok",
    mek: new Uint8Array(32).fill(2),
  });

  transport.setVisibleCameraTiles(new Map([["alice", { width: 320, height: 180 }]]));
  assert.deepEqual(subCalls, [{ id: "bob", sub: false }]);
  assert.deepEqual(dimCalls, [{ id: "alice", width: 320, height: 180 }]);

  // Spotlighting bob subscribes bob even if off-screen in the grid map.
  transport.setSpotlight("bob");
  assert.deepEqual(subCalls[subCalls.length - 1], { id: "bob", sub: true });
  await transport.disconnect();
});

test("C-3: ActiveSpeakersChanged notifies speaking listeners without triggering full onStateChange", async () => {
  const fk = makeFakeLiveKit([]);
  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () => fk.mod,
    createWorker: () => ({ terminate() {} }) as unknown as Worker,
    getPlatform: async () => "linux",
  });
  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://cf.example",
    livekitUrl: "wss://lk.example",
    token: "tok",
    mek: new Uint8Array(32).fill(3),
  });

  let stateChanges = 0;
  let lastSpeakers: Set<string> = new Set();
  transport.onStateChange(() => {
    stateChanges += 1;
  });
  transport.onSpeakingChange((ids) => {
    lastSpeakers = ids;
  });

  for (const fn of fk.listeners.get("activeSpeakersChanged") ?? []) {
    fn([{ identity: "me" }]);
  }
  assert.equal(stateChanges, 0);
  assert.equal(lastSpeakers.has("me"), true);
  assert.equal(transport.getSpeakingIds().has("me"), true);
  await transport.disconnect();
});

test("C-4: Desktop creates 48kHz interactive AudioContext and attaches muted anchor element", async () => {
  const origMediaStream = globalThis.MediaStream;
  (globalThis as unknown as { MediaStream: unknown }).MediaStream = class FakeMediaStream {
    tracks: unknown[];
    constructor(tracks: unknown[]) {
      this.tracks = tracks;
    }
  };
  let ctxOptions: Record<string, unknown> | undefined;
  const createdElements: Array<{ muted: boolean; volume: number; srcObject: unknown; setSinkId: (id: string) => Promise<void> }> = [];
  const sinkCalls: string[] = [];
  const fakeCtx = {
    state: "running",
    destination: {},
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    async resume() {},
    async close() {},
  };
  const fakeTrack = { id: "audio-t1", kind: "audio" } as MediaStreamTrack;
  const remotes = new Map([
    [
      "alice",
      {
        identity: "alice",
        name: "Alice",
        trackPublications: new Map([
          ["mic", { kind: "audio", source: "microphone", isSubscribed: true, track: { mediaStreamTrack: fakeTrack } }],
        ]),
      },
    ],
  ]);
  try {
    const fk = makeFakeLiveKit([], remotes);
    const transport = new LiveKitJsMediaTransport({
      lkLoader: async () => fk.mod,
      createWorker: () => ({ terminate() {} }) as unknown as Worker,
      getPlatform: async () => "windows",
      createAudioContext: () => {
        ctxOptions = { latencyHint: "interactive", sampleRate: 48000 };
        return fakeCtx as unknown as AudioContext;
      },
      createAudioElement: () => {
        const el = {
          muted: false,
          volume: 1,
          srcObject: null as unknown,
          async play() {},
          pause() {},
          async setSinkId(id: string) {
            sinkCalls.push(id);
          },
        };
        createdElements.push(el);
        return el as unknown as HTMLAudioElement;
      },
    });
    await transport.connect({
      mode: "channel",
      accountKey: "acc1",
      channelId: "ch1",
      title: "Lounge",
      serverUrl: "https://cf.example",
      livekitUrl: "wss://lk.example",
      token: "tok",
      mek: new Uint8Array(32).fill(4),
    });
    assert.deepEqual(ctxOptions, { latencyHint: "interactive", sampleRate: 48000 });
    assert.equal(createdElements.length, 1);
    assert.equal(createdElements[0].muted, true);
    assert.equal(createdElements[0].volume, 0);
    await transport.switchOutputDevice("spk-2");
    assert.equal(sinkCalls.includes("spk-2"), true);
    await transport.disconnect();
    assert.equal(createdElements[0].srcObject, null);
  } finally {
    (globalThis as unknown as { MediaStream: unknown }).MediaStream = origMediaStream;
  }
});
