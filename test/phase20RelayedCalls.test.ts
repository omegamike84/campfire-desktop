import test from "node:test";
import assert from "node:assert/strict";
import { filterTurnOnlyIceServers, LiveKitJsMediaTransport } from "../src/services/mediaTransport.ts";

test("R3 desktop filterTurnOnlyIceServers strips STUN and keeps TURN/TURNS", () => {
  const out = filterTurnOnlyIceServers([
    { urls: ["stun:stun.example.test:3478"] },
    {
      urls: ["stun:mixed.test:3478", "turn:t1.example.test:3478", "TURNS:t2.example.test:5349"],
      username: "u1",
      credential: "c1",
    },
  ]);
  assert.deepEqual(out, [
    {
      urls: ["turn:t1.example.test:3478", "TURNS:t2.example.test:5349"],
      username: "u1",
      credential: "c1",
    },
  ]);
});

test("R3 desktop relayOnly fails closed without TURN and passes relay rtcConfig with TURN", async () => {
  let capturedRoomOpts: Record<string, unknown> | null = null;
  let capturedConnectOpts: Record<string, unknown> | null = null;
  const fakeRoom = {
    localParticipant: {
      identity: "u1",
      trackPublications: new Map(),
      setMicrophoneEnabled: async () => {},
      setCameraEnabled: async () => {},
      publishTrack: async () => {},
      unpublishTrack: async () => {},
    },
    remoteParticipants: new Map(),
    on: () => {},
    connect: async (_url: string, _tok: string, opts?: Record<string, unknown>) => {
      capturedConnectOpts = opts ?? null;
    },
    disconnect: async () => {},
    setE2EEEnabled: async () => {},
    switchActiveDevice: async () => {},
  };
  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () => ({
      isE2EESupported: () => true,
      ExternalE2EEKeyProvider: class {
        async setKey() {}
      },
      Room: class {
        constructor(opts: Record<string, unknown>) {
          capturedRoomOpts = opts;
          return fakeRoom as unknown as this;
        }
      } as never,
      RoomEvent: {
        ParticipantConnected: "pc",
        ParticipantDisconnected: "pd",
        TrackSubscribed: "ts",
        TrackUnsubscribed: "tu",
        TrackPublished: "tp",
        TrackUnpublished: "tup",
        TrackMuted: "tm",
        TrackUnmuted: "tum",
        LocalTrackPublished: "ltp",
        LocalTrackUnpublished: "ltup",
        Disconnected: "dc",
      },
    }),
    createWorker: () => ({ terminate: () => {} }) as unknown as Worker,
    enumerateNavigatorDevices: async () => [],
  });

  await assert.rejects(
    () =>
      transport.connect({
        mode: "dm_call",
        accountKey: "a1",
        channelId: "dm1",
        dmId: "dm1",
        title: "Call",
        serverUrl: "https://alpha.example.test",
        livekitUrl: "wss://alpha.example.test/api/v1/dms/dm1/call/ws-relay/r1",
        token: "lk-jwt",
        mek: new Uint8Array(32).fill(7),
        relayOnly: true,
        relayIceServers: [{ urls: ["stun:stun.example.test:3478"] }],
      }),
    /TURN\/TURNS relay server/,
  );
  assert.equal(capturedRoomOpts, null);

  await transport.connect({
    mode: "dm_call",
    accountKey: "a1",
    channelId: "dm1",
    dmId: "dm1",
    title: "Call",
    serverUrl: "https://alpha.example.test",
    livekitUrl: "wss://alpha.example.test/api/v1/dms/dm1/call/ws-relay/r1",
    token: "lk-jwt",
    mek: new Uint8Array(32).fill(7),
    relayOnly: true,
    relayIceServers: [
      { urls: ["stun:stun.example.test:3478", "turns:turn.alpha.example.test:5349"], username: "u", credential: "c" },
    ],
  });
  const expectedRtc = {
    iceTransportPolicy: "relay",
    iceServers: [{ urls: ["turns:turn.alpha.example.test:5349"], username: "u", credential: "c" }],
  };
  assert.deepEqual(capturedRoomOpts?.rtcConfig, expectedRtc);
  assert.deepEqual(capturedConnectOpts?.rtcConfig, expectedRtc);
  await transport.disconnect();
});
