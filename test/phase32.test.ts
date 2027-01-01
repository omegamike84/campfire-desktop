import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LiveKitJsMediaTransport } from "../src/services/mediaTransport.ts";
import { DEFAULT_PREFERENCES } from "../src/types.ts";
import {
  selectAudioTransportBackend,
  type NativeAudioEngineStatusDto,
} from "../src/services/nativeMediaBridge.ts";
import {
  CFVF_FORMAT_I420,
  CFVF_HEADER_LEN,
  decodeCfvfFrame,
  i420ToRgba,
} from "../src/utils/nativeVideoFrame.ts";

function buildCfvfI420Packet(
  kind: number,
  identity: string,
  width: number,
  height: number,
  yuv: Uint8Array,
): Uint8Array {
  const idBytes = new TextEncoder().encode(identity);
  const out = new Uint8Array(CFVF_HEADER_LEN + idBytes.length + yuv.length);
  out[0] = 0x43; // C
  out[1] = 0x46; // F
  out[2] = 0x56; // V
  out[3] = 0x46; // F
  out[4] = kind;
  out[5] = CFVF_FORMAT_I420;
  out[6] = idBytes.length & 0xff;
  out[7] = (idBytes.length >> 8) & 0xff;
  out[8] = width & 0xff;
  out[9] = (width >> 8) & 0xff;
  out[10] = height & 0xff;
  out[11] = (height >> 8) & 0xff;
  out.set(idBytes, CFVF_HEADER_LEN);
  out.set(yuv, CFVF_HEADER_LEN + idBytes.length);
  return out;
}

const baseNativeStatus: NativeAudioEngineStatusDto = {
  ready_for_calls: true,
  sframe_supported: true,
  video_supported: true,
  native_screen_capture_supported: false,
  hardware_video_encoders: [],
  direct_ptt_gate: true,
  dsp_supported: true,
  transport_backend: "livekit-rust-sframe-v1",
  audio_backend: "pipewire",
  detected_libraries: [],
  notes: [],
};

test("Phase 32 W1: decodeCfvfFrame decodes planar I420 and software fallback converts BT.709 accurately", () => {
  const w = 4;
  const h = 4;
  const yLen = w * h;
  const uvLen = (w / 2) * (h / 2);
  const yuv = new Uint8Array(yLen + uvLen * 2);
  // Pure BT.709 limited-range red-ish sample: Y=63, U=102, V=240
  yuv.fill(63, 0, yLen);
  yuv.fill(102, yLen, yLen + uvLen);
  yuv.fill(240, yLen + uvLen);

  const pkt = buildCfvfI420Packet(1, "alice", w, h, yuv);
  const decoded = decodeCfvfFrame(pkt);
  assert.ok(decoded);
  assert.equal(decoded.kind, "screen");
  assert.equal(decoded.format, "i420");
  assert.equal(decoded.identity, "alice");
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.equal(decoded.rgba, undefined);
  assert.ok(decoded.yuv);
  assert.equal(decoded.yuv.byteLength, yLen + uvLen * 2);

  const rgba = i420ToRgba(decoded.yuv, w, h);
  assert.equal(rgba.byteLength, w * h * 4);
  assert.ok(rgba[0] > 220 && rgba[1] < 35 && rgba[2] < 35 && rgba[3] === 255);

  // Truncated I420 packet rejected
  assert.equal(decodeCfvfFrame(pkt.subarray(0, pkt.length - 1)), null);
});

test("Phase 32 W1: hybrid video routing keeps Win/Mac video on HW WebView until direct Rust capture", () => {
  // Audio-only stays native on all OSes
  for (const platform of ["windows", "macos", "linux"]) {
    assert.equal(
      selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: false, platform }, baseNativeStatus),
      "native-audio",
    );
  }
  // Video on Windows/macOS uses WebView2/WKWebView HW H.264 before Wave 32.3
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: true, platform: "windows" }, baseNativeStatus),
    "livekit-js",
  );
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: true, platform: "macos" }, baseNativeStatus),
    "livekit-js",
  );
  // Video on Linux stays native to avoid WebKitGTK webrtcbin
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: true, platform: "linux" }, baseNativeStatus),
    "native-audio",
  );
  // Once native_screen_capture_supported is true, all platforms unify on native Rust
  const unifiedStatus = { ...baseNativeStatus, native_screen_capture_supported: true };
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: true, platform: "windows" }, unifiedStatus),
    "native-audio",
  );
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: true, platform: "macos" }, unifiedStatus),
    "native-audio",
  );
});

test("Phase 32 W1: native mode syncs visible camera tiles and starts/stops stereo screen audio", async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  let startStreamHasAudio: boolean | undefined;

  const makeMockTrack = (id: string) => ({
    id,
    kind: "video",
    readyState: "live",
    stop() {
      this.readyState = "ended";
    },
    getSettings: () => ({ width: 1280, height: 720 }),
    addEventListener() {},
    removeEventListener() {},
  });

  const transport = new LiveKitJsMediaTransport({
    getPlatform: async () => "linux",
    getNativeAudioStatus: async () => baseNativeStatus,
    createChannel: <T>() => ({ onmessage: (_msg: T) => {} }),
    getDisplayMedia: async () => {
      const tr = makeMockTrack("scr-1");
      return {
        getVideoTracks: () => [tr],
        getAudioTracks: () => [],
        getTracks: () => [tr],
      } as unknown as MediaStream;
    },
    invokeFn: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ cmd, args });
      if (cmd === "media_native_audio_connect") {
        return {
          connected: true,
          e2ee_enabled: true,
          mic_enabled: true,
          local_identity: "me",
          local_name: "Me",
          backend: "livekit-rust-sframe-v1",
          session_id: "sess-w1",
          warnings: [],
        } as T;
      }
      if (cmd === "media_native_screen_audio_start") {
        return true as T;
      }
      return undefined as T;
    },
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Squad",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "tok",
    mek: new Uint8Array(32).fill(0x42),
    preferNativeAudio: true,
    roomApi: {
      startStream: async (_chId, opts) => {
        startStreamHasAudio = opts.hasAudio;
      },
      stopStream: async () => {},
    },
  });

  // Visible camera sync deduplicates identical payloads
  transport.setVisibleCameraTiles(new Set(["bob", "alice"]));
  transport.setVisibleCameraTiles(new Set(["alice", "bob"]));
  const visCalls = calls.filter((c) => c.cmd === "media_native_video_sync_visible_cameras");
  assert.equal(visCalls.length, 1);
  assert.deepEqual(visCalls[0].args?.identities, ["alice", "bob"]);

  // Spotlight merges into visible set
  transport.setSpotlight("charlie");
  const visCalls2 = calls.filter((c) => c.cmd === "media_native_video_sync_visible_cameras");
  assert.equal(visCalls2.length, 2);
  assert.deepEqual(visCalls2[1].args?.identities, ["alice", "bob", "charlie"]);

  // Native screen share with app audio target publishes stereo native screen audio
  const started = await transport.startScreenShare({
    preset: "720p30",
    includeAudio: true,
    appAudioTargetId: "1234",
  });
  assert.equal(started, true);
  assert.equal(startStreamHasAudio, true);
  assert.ok(
    calls.some(
      (c) => c.cmd === "media_native_screen_audio_start" && c.args?.targetId === "1234",
    ),
  );

  await transport.stopScreenShare();
  assert.ok(calls.some((c) => c.cmd === "media_native_screen_audio_stop"));

  await transport.disconnect();
});

test("Phase 32 W2: audio_profile defaults to voice_standard, forwards to native connect, and exposes VoiceTab selector", async () => {
  assert.equal(DEFAULT_PREFERENCES.audio_profile, "voice_standard");

  const connectCalls: Array<Record<string, unknown>> = [];
  const transport = new LiveKitJsMediaTransport({
    getPlatform: async () => "linux",
    getNativeAudioStatus: async () => baseNativeStatus,
    createChannel: <T>() => ({ onmessage: (_msg: T) => {} }),
    invokeFn: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      if (cmd === "media_native_audio_connect") {
        connectCalls.push((args?.params ?? {}) as Record<string, unknown>);
        return {
          connected: true,
          e2ee_enabled: true,
          mic_enabled: true,
          local_identity: "me",
          local_name: "Me",
          backend: "livekit-rust-sframe-v1",
          session_id: "sess-w2",
          warnings: [],
        } as T;
      }
      return undefined as T;
    },
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Music Room",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "tok",
    mek: new Uint8Array(32).fill(0x11),
    preferNativeAudio: true,
  });
  assert.equal(connectCalls[0]?.audio_profile, "voice_standard");
  await transport.disconnect();

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch2",
    title: "Music Room",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "tok",
    mek: new Uint8Array(32).fill(0x11),
    preferNativeAudio: true,
    audioProfile: "music_high_fidelity",
  });
  assert.equal(connectCalls[1]?.audio_profile, "music_high_fidelity");
  await transport.disconnect();

  const voiceTabSrc = readFileSync(
    new URL("../src/components/settings/VoiceTab.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(voiceTabSrc.includes('value="voice_standard"'));
  assert.ok(voiceTabSrc.includes('value="voice_low_latency"'));
  assert.ok(voiceTabSrc.includes('value="music_high_fidelity"'));
});

test("Phase 32 W3: direct Rust screen capture skips getDisplayMedia, sets local I420 tile, and stops cleanly", async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  let displayMediaCalls = 0;
  let startStreamHasAudio: boolean | undefined;

  const unifiedStatus: NativeAudioEngineStatusDto = {
    ...baseNativeStatus,
    native_screen_capture_supported: true,
    hardware_video_encoders: ["vaapi"],
  };

  const transport = new LiveKitJsMediaTransport({
    getPlatform: async () => "windows",
    getNativeAudioStatus: async () => unifiedStatus,
    createChannel: <T>() => ({ onmessage: (_msg: T) => {} }),
    getDisplayMedia: async () => {
      displayMediaCalls += 1;
      throw new Error("getDisplayMedia should not be called when direct Rust capture succeeds");
    },
    invokeFn: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ cmd, args });
      if (cmd === "media_native_audio_connect") {
        return {
          connected: true,
          e2ee_enabled: true,
          mic_enabled: true,
          local_identity: "me",
          local_name: "Me",
          backend: "livekit-rust-sframe-v1",
          session_id: "sess-w3",
          warnings: [],
        } as T;
      }
      if (cmd === "media_native_screen_capture_start") {
        return { started: true, width: 1920, height: 1080 } as T;
      }
      if (cmd === "media_native_screen_audio_start") {
        return true as T;
      }
      return undefined as T;
    },
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Game Night",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "tok",
    mek: new Uint8Array(32).fill(0x55),
    startWithVideo: true,
    preferNativeAudio: true,
    roomApi: {
      startStream: async (_chId, opts) => {
        startStreamHasAudio = opts.hasAudio;
      },
      stopStream: async () => {},
    },
  });

  const started = await transport.startScreenShare({
    preset: "1080p60",
    includeAudio: true,
    appAudioTargetId: "999",
    contentHint: "motion",
  });
  assert.equal(started, true);
  assert.equal(displayMediaCalls, 0);
  assert.equal(startStreamHasAudio, true);
  const localTile = transport.getState().participants.find((p) => p.isLocal);
  assert.equal(localTile?.screenSharing, true);
  assert.equal(localTile?.screenTrack, null);
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "media_native_screen_capture_start" &&
        c.args?.preset === "1080p60" &&
        c.args?.contentHint === "motion",
    ),
  );

  await transport.stopScreenShare();
  assert.ok(calls.some((c) => c.cmd === "media_native_screen_capture_stop"));
  assert.ok(calls.some((c) => c.cmd === "media_native_screen_audio_stop"));
  await transport.disconnect();
});

test("Phase 32 W3: native screen share falls back cleanly to getDisplayMedia when direct capture throws", async () => {
  let displayMediaCalls = 0;
  const makeMockTrack = (id: string) => ({
    id,
    kind: "video",
    readyState: "live",
    stop() {
      this.readyState = "ended";
    },
    getSettings: () => ({ width: 1280, height: 720 }),
    addEventListener() {},
    removeEventListener() {},
  });

  const transport = new LiveKitJsMediaTransport({
    getPlatform: async () => "linux",
    getNativeAudioStatus: async () => ({
      ...baseNativeStatus,
      native_screen_capture_supported: true,
    }),
    createChannel: <T>() => ({ onmessage: (_msg: T) => {} }),
    getDisplayMedia: async () => {
      displayMediaCalls += 1;
      const tr = makeMockTrack("scr-fb");
      return {
        getVideoTracks: () => [tr],
        getAudioTracks: () => [],
        getTracks: () => [tr],
      } as unknown as MediaStream;
    },
    invokeFn: async <T>(cmd: string): Promise<T> => {
      if (cmd === "media_native_audio_connect") {
        return {
          connected: true,
          e2ee_enabled: true,
          mic_enabled: true,
          local_identity: "me",
          local_name: "Me",
          backend: "livekit-rust-sframe-v1",
          session_id: "sess-w3-fb",
          warnings: [],
        } as T;
      }
      if (cmd === "media_native_screen_capture_start") {
        throw new Error("headless capture unavailable");
      }
      return undefined as T;
    },
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Fallback",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "tok",
    mek: new Uint8Array(32).fill(0x56),
    preferNativeAudio: true,
  });

  const started = await transport.startScreenShare({ preset: "720p30" });
  assert.equal(started, true);
  assert.equal(displayMediaCalls, 1);
  await transport.disconnect();

  const mediaStageSrc = readFileSync(
    new URL("../src/components/MediaStage.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(mediaStageSrc.includes("canRenderNativeLocalScreen"));

  const voiceTabSrc = readFileSync(
    new URL("../src/components/settings/VoiceTab.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(voiceTabSrc.includes("Direct OS Capture"));
  assert.ok(voiceTabSrc.includes("HW Encoders:"));
});
