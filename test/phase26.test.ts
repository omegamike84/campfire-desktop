import assert from "node:assert/strict";
import test from "node:test";
import { LiveKitJsMediaTransport, selectPreferredVideoCodec } from "../src/services/mediaTransport.ts";
import {
  STREAM_POPOUT_FOCUSED_INTERVAL_MS,
  STREAM_POPOUT_UNFOCUSED_INTERVAL_MS,
  computeStreamPopoutIntervalMs,
} from "../src/utils/streamPopout.ts";

test("selectPreferredVideoCodec chooses h264 on win/mac, vp8 on linux, never av1", () => {
  assert.equal(selectPreferredVideoCodec("windows"), "h264");
  assert.equal(selectPreferredVideoCodec("macos"), "h264");
  assert.equal(selectPreferredVideoCodec("linux"), "vp8");
  assert.equal(selectPreferredVideoCodec("freebsd"), "vp8");

  // Never selects av1; honors availableCodecs fallback
  assert.equal(selectPreferredVideoCodec("linux", ["av1"]), "vp8");
  assert.equal(selectPreferredVideoCodec("linux", ["h264", "av1"]), "h264");
  assert.equal(selectPreferredVideoCodec("windows", ["vp8", "av1"]), "vp8");
  assert.equal(selectPreferredVideoCodec("macos", ["h264", "vp8", "av1"]), "h264");
});

test("computeStreamPopoutIntervalMs adapts between focused (50ms) and unfocused (165ms)", () => {
  assert.equal(STREAM_POPOUT_FOCUSED_INTERVAL_MS, 50);
  assert.equal(STREAM_POPOUT_UNFOCUSED_INTERVAL_MS, 165);
  assert.equal(computeStreamPopoutIntervalMs(true), 50);
  assert.equal(computeStreamPopoutIntervalMs(false), 165);
});

test("startScreenShare sets contentHint, maintain-resolution, and preferred videoCodec, and TrackSubscribed does not poll applyOutput", async () => {
  let capturedRoomOpts: Record<string, unknown> | null = null;
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const publishedTracks: Array<{ track: unknown; opts?: Record<string, unknown> }> = [];
  const applyOutputCalls: string[] = [];

  class FakeRoom {
    localParticipant = {
      identity: "me",
      name: "Me",
      isMicrophoneEnabled: true,
      isCameraEnabled: false,
      trackPublications: new Map(),
      setMicrophoneEnabled: async () => {},
      setCameraEnabled: async () => {},
      publishTrack: async (track: unknown, opts?: Record<string, unknown>) => {
        publishedTracks.push({ track, opts });
      },
      unpublishTrack: async () => {},
    };
    remoteParticipants = new Map();
    constructor(opts: Record<string, unknown>) {
      capturedRoomOpts = opts;
    }
    on(event: string, fn: (...args: unknown[]) => void) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    }
    async setE2EEEnabled() {}
    async connect() {}
    async disconnect() {}
    async switchActiveDevice() {}
  }

  const fakeLk = {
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
      Reconnecting: "reconnecting",
      Reconnected: "reconnected",
      Disconnected: "disconnected",
    },
    Track: { Source: { ScreenShare: "screen_share", ScreenShareAudio: "screen_share_audio", Camera: "camera", Microphone: "microphone" } },
    ExternalE2EEKeyProvider: class {
      async setKey() {}
    },
    isE2EESupported: () => true,
  };

  const fakeTrack = {
    kind: "video",
    contentHint: "",
    stop() {},
    addEventListener() {},
    removeEventListener() {},
  };

  const transport = new LiveKitJsMediaTransport({
    lkLoader: async () => fakeLk as never,
    getPlatform: async () => "windows",
    createWorker: async () => ({ terminate() {}, addEventListener() {} } as unknown as Worker),
    audioOutputOps: {
      listOutputs: async () => [],
      applyOutput: async (label) => {
        applyOutputCalls.push(label);
      },
    },
    getDisplayMedia: async () =>
      ({
        getVideoTracks: () => [fakeTrack],
        getAudioTracks: () => [],
        getTracks: () => [fakeTrack],
      } as unknown as MediaStream),
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://cf.example.org",
    livekitUrl: "wss://lk.example.org",
    token: "tok",
    mek: new Uint8Array(32).fill(7),
    preferredDevices: { output: "usb-headset" },
  });

  const pubDefaults = (capturedRoomOpts as { publishDefaults?: Record<string, unknown> } | null)?.publishDefaults;
  assert.equal(pubDefaults?.videoCodec, "h264");
  assert.equal(pubDefaults?.backupCodec, false);

  // Connected once -> applyOutput called once
  assert.equal(applyOutputCalls.length, 1);

  // TrackSubscribed for audio must NOT re-poll media_apply_output_device (even after 600ms)
  const trackSubHandlers = listeners.get("trackSubscribed") ?? [];
  for (const fn of trackSubHandlers) {
    fn({ kind: "audio" });
  }
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(applyOutputCalls.length, 1);

  // 720p30 defaults to contentHint = "detail"
  await transport.startScreenShare({ preset: "720p30" });
  assert.equal(fakeTrack.contentHint, "detail");
  assert.equal(publishedTracks[0]?.opts?.degradationPreference, "maintain-resolution");
  assert.equal(publishedTracks[0]?.opts?.videoCodec, "h264");

  // 1080p60 defaults to contentHint = "motion"
  await transport.startScreenShare({ preset: "1080p60" });
  assert.equal(fakeTrack.contentHint, "motion");

  // Explicit contentHint override wins
  await transport.startScreenShare({ preset: "1080p60", contentHint: "detail" });
  assert.equal(fakeTrack.contentHint, "detail");

  await transport.disconnect();
});
