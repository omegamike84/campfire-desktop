import assert from "node:assert/strict";
import test from "node:test";
import { ADMIN_TABS, canAccessAdminTab } from "../src/components/admin/adminHelpers.ts";
import {
  LiveKitJsMediaTransport,
  type LiveKitLikeModule,
  type LiveKitLikeRoom,
} from "../src/services/mediaTransport.ts";

type InvokeFn = (cmd: string, args?: any) => Promise<any>;
let currentInvoke: InvokeFn = async () => undefined;

(globalThis as any).window = {
  __TAURI_INTERNALS__: {
    invoke: (cmd: string, args?: any) => currentInvoke(cmd, args),
  },
  addEventListener() {},
  removeEventListener() {},
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
};

const { TauriPinStorage } = await import("../src/sdk/storeClient.ts");

function makeFakeRoom(): { room: LiveKitLikeRoom; calls: string[]; handlers: Map<string, Array<(...args: any[]) => void>> } {
  const calls: string[] = [];
  const handlers = new Map<string, Array<(...args: any[]) => void>>();
  const room: LiveKitLikeRoom = {
    localParticipant: {
      identity: "me",
      name: "Me",
      isMicrophoneEnabled: true,
      isCameraEnabled: false,
      isScreenShareEnabled: false,
      trackPublications: new Map(),
      async setMicrophoneEnabled(enabled) {
        calls.push(`mic:${enabled}`);
      },
      async setCameraEnabled(enabled) {
        calls.push(`cam:${enabled}`);
      },
      async publishTrack() {},
      async unpublishTrack() {},
    },
    remoteParticipants: new Map(),
    on(event, listener) {
      const list = handlers.get(event) ?? [];
      list.push(listener);
      handlers.set(event, list);
      return room;
    },
    async connect() {
      calls.push("connect");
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
  return { room, calls, handlers };
}

test("output device switch invokes setSinkId and Default re-selection is not skipped", async () => {
  const sinkCalls: string[] = [];
  const fakeCtx = {
    state: "running",
    destination: {},
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    resume: async () => {},
    close: async () => {},
    setSinkId: async (id: string) => {
      sinkCalls.push(id);
    },
  } as unknown as AudioContext;

  const { room, calls } = makeFakeRoom();
  const audioTrack = { id: "a1", kind: "audio", stop() {} } as unknown as MediaStreamTrack;
  room.remoteParticipants.set("peer1", {
    identity: "peer1",
    name: "Alice",
    trackPublications: new Map([
      ["pub1", { kind: "audio", track: { mediaStreamTrack: audioTrack, kind: "audio" }, isSubscribed: true }],
    ]),
  });

  const lk: LiveKitLikeModule = {
    isE2EESupported: () => true,
    ExternalE2EEKeyProvider: class {
      async setKey() {}
    },
    Room: class {
      constructor() {
        return room as any;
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
      Disconnected: "disconnected",
    },
  };

  const origMediaStream = (globalThis as any).MediaStream;
  (globalThis as any).MediaStream = class {
    tracks: MediaStreamTrack[];
    constructor(tracks: MediaStreamTrack[]) {
      this.tracks = tracks;
    }
  };
  try {
    const t = new LiveKitJsMediaTransport({
      lkLoader: async () => lk,
      createWorker: () => ({ terminate() {} }) as unknown as Worker,
      createAudioContext: () => fakeCtx,
      createAudioElement: () => null,
      audioOutputOps: { listOutputs: async () => [], applyOutput: async () => 0 },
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
      mek: new Uint8Array(32).fill(1),
    });

    await t.switchOutputDevice("spk-usb");
    await t.switchOutputDevice("Default");
    await t.switchInputDevice("Default");
    await t.switchVideoDevice("Default");

    assert.deepEqual(sinkCalls, ["spk-usb", ""]);
    assert.ok(calls.includes("switch:audiooutput:spk-usb"));
    assert.ok(calls.includes("switch:audiooutput:default"));
    assert.ok(calls.includes("switch:audioinput:default"));
    assert.ok(calls.includes("switch:videoinput:default"));
    await t.disconnect();
  } finally {
    if (origMediaStream === undefined) delete (globalThis as any).MediaStream;
    else (globalThis as any).MediaStream = origMediaStream;
  }
});

test("updateSFrameKey rotates key mid-call and zeroes MEK buffer in finally", async () => {
  const seenKeys: number[] = [];
  let shouldThrow = false;
  const { room } = makeFakeRoom();
  const lk: LiveKitLikeModule = {
    isE2EESupported: () => true,
    ExternalE2EEKeyProvider: class {
      async setKey(buf: ArrayBufferLike) {
        const view = new Uint8Array(buf);
        seenKeys.push(view[0]);
        if (shouldThrow) throw new Error("key rotate boom");
      }
    },
    Room: class {
      constructor() {
        return room as any;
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
      Disconnected: "disconnected",
    },
  };

  const t = new LiveKitJsMediaTransport({
    lkLoader: async () => lk,
    createWorker: () => ({ terminate() {} }) as unknown as Worker,
    createAudioContext: () => null,
    createAudioElement: () => null,
    enumerateNavigatorDevices: async () => [],
  });

  await t.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Call",
    serverUrl: "https://example.org",
    livekitUrl: "wss://example.org/lk",
    token: "tok",
    mek: new Uint8Array(32).fill(0x11),
  });

  const newMek = new Uint8Array(32).fill(0x42);
  await t.updateSFrameKey(newMek);
  assert.deepEqual(seenKeys, [0x11, 0x42]);
  assert.ok(newMek.every((b) => b === 0), "newMek must be zeroed after updateSFrameKey");

  shouldThrow = true;
  const failingMek = new Uint8Array(32).fill(0x77);
  await assert.rejects(() => t.updateSFrameKey(failingMek), /key rotate boom/);
  assert.ok(failingMek.every((b) => b === 0), "failingMek must be zeroed in finally");

  await t.disconnect();
});

test("invites admin tab is ownerAdminOnly and denied to moderators", () => {
  const tab = ADMIN_TABS.find((t) => t.id === "invites");
  assert.ok(tab);
  assert.equal(tab.ownerAdminOnly, true);
  assert.equal(canAccessAdminTab("moderator", "invites"), false);
  assert.equal(canAccessAdminTab("admin", "invites"), true);
  assert.equal(canAccessAdminTab("owner", "invites"), true);
});

test("TauriPinStorage.save() invokes store_delete_pin for removed pins and namespaces device pins", async () => {
  const ops: Array<{ cmd: string; args: any }> = [];
  const backendPins = new Map<string, string>([
    ["server:https://a.test", "aa"],
    ["device:dev1", "bb"],
    ["device:dev2", "cc"],
  ]);
  currentInvoke = async (cmd, args) => {
    ops.push({ cmd, args });
    if (cmd === "store_list_pins") {
      return Object.fromEntries(backendPins.entries());
    }
    if (cmd === "store_set_pin") {
      backendPins.set(args.pinKey, args.fingerprint);
    }
    if (cmd === "store_delete_pin") {
      backendPins.delete(args.pinKey);
    }
    return undefined;
  };

  const storage = new TauriPinStorage();
  const loaded = await storage.load();
  assert.equal(loaded["device:dev1"], "bb");
  assert.equal(loaded["device:dev2"], "cc");

  await storage.save({
    "server:https://a.test": "aa",
    "device:dev1": "bb-new",
  });

  assert.equal(backendPins.has("device:dev2"), false);
  assert.equal(backendPins.get("device:dev1"), "bb-new");
  assert.ok(ops.some((o) => o.cmd === "store_delete_pin" && o.args.pinKey === "device:dev2"));
  assert.ok(ops.some((o) => o.cmd === "store_set_pin" && o.args.pinKey === "device:dev1" && o.args.fingerprint === "bb-new"));

  // Per-origin device pin scoping keeps origins isolated without clobbering sibling origins.
  backendPins.clear();
  const s2 = new TauriPinStorage();
  await s2.load();
  const originA = s2.createOriginScopedPinStorage("https://a.example/");
  const originB = s2.createOriginScopedPinStorage("https://b.example");
  await originA.save({ "device:same-id": "1111" });
  await originB.save({ "device:same-id": "2222" });
  assert.equal(backendPins.get("device:https://a.example:same-id"), "1111");
  assert.equal(backendPins.get("device:https://b.example:same-id"), "2222");
  assert.equal((await originA.load())["device:same-id"], "1111");
  assert.equal((await originB.load())["device:same-id"], "2222");
  await originA.save({});
  assert.equal(backendPins.has("device:https://a.example:same-id"), false);
  assert.equal(backendPins.get("device:https://b.example:same-id"), "2222");
});
