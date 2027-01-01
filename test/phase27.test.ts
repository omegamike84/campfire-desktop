import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import {
  APP_AUDIO_FMT_F32LE,
  APP_AUDIO_FMT_S16LE,
  APP_AUDIO_PCM_HEADER_BYTES,
  APP_AUDIO_PCM_MAGIC,
  LoopbackJitterRingBuffer,
  decodeCfapPcmFrame,
} from "../src/utils/appAudioRingBuffer.ts";
import {
  AppAudioLoopbackTrack,
  selectAudioTransportBackend,
  type LoopbackAudioContext,
  type LoopbackWorkletNode,
  type NativeAudioEngineStatusDto,
  type NativeAudioEventDto,
} from "../src/services/nativeMediaBridge.ts";
import { LiveKitJsMediaTransport } from "../src/services/mediaTransport.ts";
import { DEFAULT_PREFERENCES } from "../src/types.ts";
import {
  CFVF_HEADER_LEN,
  computeEvenScaledDimensions,
  decodeCfvfFrame,
  type DecodedCfvfFrame,
} from "../src/utils/nativeVideoFrame.ts";

function buildCfapFrame(
  sampleRate: number,
  channels: number,
  sampleFormat: number,
  payload: Uint8Array,
): Uint8Array {
  const buf = new Uint8Array(APP_AUDIO_PCM_HEADER_BYTES + payload.byteLength);
  const view = new DataView(buf.buffer);
  view.setUint32(0, APP_AUDIO_PCM_MAGIC, true);
  view.setUint32(4, sampleRate, true);
  view.setUint16(8, channels, true);
  view.setUint16(10, sampleFormat, true);
  buf.set(payload, APP_AUDIO_PCM_HEADER_BYTES);
  return buf;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

test("decodeCfapPcmFrame round-trips s16le and f32le and rejects malformed frames", () => {
  const s16 = new Int16Array([0, 16384, -16384, 32767, -32768]);
  const s16Frame = buildCfapFrame(48000, 1, APP_AUDIO_FMT_S16LE, new Uint8Array(s16.buffer));
  const dec1 = decodeCfapPcmFrame(s16Frame);
  assert.ok(dec1);
  assert.equal(dec1.sampleRate, 48000);
  assert.equal(dec1.channels, 1);
  assert.equal(dec1.frameCount, 5);
  assert.equal(dec1.samples[0], 0);
  assert.ok(Math.abs(dec1.samples[1] - 0.5) < 0.001);
  assert.ok(Math.abs(dec1.samples[2] + 0.5) < 0.001);
  assert.equal(dec1.samples[3], 1);
  assert.equal(dec1.samples[4], -1);

  const f32 = new Float32Array([0.25, -0.25, Number.NaN, 2.0]);
  const f32Frame = buildCfapFrame(48000, 2, APP_AUDIO_FMT_F32LE, new Uint8Array(f32.buffer));
  const dec2 = decodeCfapPcmFrame(f32Frame);
  assert.ok(dec2);
  assert.equal(dec2.frameCount, 2);
  assert.equal(dec2.samples[0], 0.25);
  assert.equal(dec2.samples[1], -0.25);
  assert.equal(dec2.samples[2], 0);
  assert.equal(dec2.samples[3], 1);

  // Malformed rejections
  assert.equal(decodeCfapPcmFrame(new Uint8Array(8)), null);
  const badMagic = s16Frame.slice();
  badMagic[0] = 0x00;
  assert.equal(decodeCfapPcmFrame(badMagic), null);
  assert.equal(decodeCfapPcmFrame(buildCfapFrame(1000, 1, APP_AUDIO_FMT_S16LE, new Uint8Array(4))), null);
  assert.equal(decodeCfapPcmFrame(buildCfapFrame(48000, 0, APP_AUDIO_FMT_S16LE, new Uint8Array(4))), null);
  assert.equal(decodeCfapPcmFrame(buildCfapFrame(48000, 1, 9, new Uint8Array(4))), null);
  assert.equal(decodeCfapPcmFrame(buildCfapFrame(48000, 2, APP_AUDIO_FMT_F32LE, new Uint8Array(6))), null);
});

test("LoopbackJitterRingBuffer survives 60-minute soak with zero steady underruns and bounded latency", () => {
  const ring = new LoopbackJitterRingBuffer({
    sampleRate: 48000,
    prebufferMs: 50,
    rearmMs: 40,
    maxLeadMs: 200,
    capacityMs: 350,
  });

  // Prebuffer 60 ms (3 x 20 ms chunks)
  const chunk = new Float32Array(960);
  for (let i = 0; i < chunk.length; i++) {
    chunk[i] = Math.sin((i * 2 * Math.PI * 440) / 48000) * 0.5;
  }
  const renderBlock = new Float32Array(128);

  // 180,000 * 20ms = 60 minutes. Simulate deterministic packet cadence jitter (±2 quanta per chunk).
  const totalChunks = 180_000;
  let pulledTotal = 0;
  let pushedTotal = 0;
  let maxBuffered = 0;
  const pullQuanta = [7, 8, 7, 8, 8, 7, 8, 7]; // 60/8 = 7.5 quanta (960 frames) avg per chunk

  for (let c = 0; c < totalChunks; c++) {
    ring.push(chunk);
    pushedTotal += chunk.length;
    if (ring.bufferedFrames > maxBuffered) {
      maxBuffered = ring.bufferedFrames;
    }
    if (c < 3) continue; // initial prebuffer cushion
    // Pull 7 or 8 * 128-frame render quanta (avg 960 frames = exact 20 ms)
    const quanta = pullQuanta[c & 7];
    for (let q = 0; q < quanta; q++) {
      ring.pull(renderBlock);
      pulledTotal += renderBlock.length;
    }
    assert.ok(
      ring.bufferedFrames <= ring.maxLeadFrames,
      `latency exceeded maxLeadFrames at chunk ${c}: ${ring.bufferedFrames}`,
    );
  }

  assert.equal(ring.underruns, 0, `expected 0 steady-state underruns, got ${ring.underruns}`);
  assert.ok(maxBuffered <= ring.maxLeadFrames);
  assert.ok(pulledTotal > 0 && pushedTotal === totalChunks * 960);

  // Verify stall triggers smooth fade-out to zero and rearms cleanly.
  let stallDetected = false;
  for (let q = 0; q < 200; q++) {
    const read = ring.pull(renderBlock);
    if (read < renderBlock.length && ring.underruns > 0) {
      assert.equal(renderBlock[renderBlock.length - 1], 0);
      stallDetected = true;
      break;
    }
  }
  assert.ok(stallDetected, "expected stall underrun with fade-out to 0");
  assert.equal(ring.isPlaying, false);

  ring.push(chunk);
  ring.push(chunk);
  ring.pull(renderBlock);
  assert.equal(ring.isPlaying, true);
});

test("AppAudioLoopbackTrack uses AudioWorklet + binary Channel with zero createBufferSource calls", async () => {
  let bufferSourceCalls = 0;
  let trackStopped = false;
  let workletDisconnected = false;
  let stopIpcCalled = false;
  let startCmd = "";
  const postedMessages: Array<{ type: string; samples?: Float32Array }> = [];
  let channelHandler: ((raw: ArrayBuffer | Uint8Array) => void) | null = null;

  const ctx: LoopbackAudioContext = {
    currentTime: 0,
    state: "running",
    createBuffer() {
      throw new Error("should not call createBuffer in AudioWorklet mode");
    },
    createBufferSource() {
      bufferSourceCalls += 1;
      throw new Error("should not call createBufferSource in AudioWorklet mode");
    },
    createMediaStreamDestination() {
      return {
        stream: {
          getAudioTracks: () => [
            {
              stop() {
                trackStopped = true;
              },
            } as unknown as MediaStreamTrack,
          ],
        },
        disconnect() {},
      };
    },
    async close() {},
  };

  const workletNode: LoopbackWorkletNode = {
    port: {
      postMessage(msg: unknown) {
        postedMessages.push(msg as { type: string; samples?: Float32Array });
      },
    },
    connect() {},
    disconnect() {
      workletDisconnected = true;
    },
  };

  const track = new AppAudioLoopbackTrack({
    createAudioContext: () => ctx,
    createWorkletNode: async () => workletNode,
    createChannel: (onMessage) => {
      channelHandler = onMessage;
      return { onmessage: onMessage };
    },
    invokeFn: async <T>(cmd: string) => {
      if (cmd === "media_start_app_audio_capture_channel") {
        startCmd = cmd;
        return true as T;
      }
      if (cmd === "media_stop_app_audio_capture") {
        stopIpcCalled = true;
        return undefined as T;
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    },
  });

  await track.start("42");
  assert.equal(track.isUsingWorklet(), true);
  assert.equal(startCmd, "media_start_app_audio_capture_channel");

  const s16 = new Int16Array([16384, -16384, 0, 32767]);
  const frame = buildCfapFrame(48000, 1, APP_AUDIO_FMT_S16LE, new Uint8Array(s16.buffer));
  assert.ok(channelHandler);
  (channelHandler as (raw: ArrayBuffer | Uint8Array) => void)(frame);

  assert.equal(postedMessages.length, 1);
  assert.equal(postedMessages[0].type, "pcm");
  assert.equal(postedMessages[0].samples?.length, 4);
  assert.equal(bufferSourceCalls, 0);

  await track.stop();
  assert.equal(postedMessages[postedMessages.length - 1].type, "reset");
  assert.equal(workletDisconnected, true);
  assert.equal(trackStopped, true);
  assert.equal(stopIpcCalled, true);
});

test("Rust <-> JS LiveKit SFrame v1 audio vector parity (WebCrypto HKDF + AES-128-GCM)", async () => {
  const material = new Uint8Array(32).fill(0x11);
  const ssrc = 0x01020304;
  const timestamp = 48000;
  const sendCount = 7;
  const keyIndex = 0;
  const opusFrame = new Uint8Array([0xfc, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]);

  // Pinned output from Rust `sframe::tests::golden_sframe_v1_audio_vector_roundtrips`.
  const expectedKeyHex = "bb8d262a1477cf77674bd2409dab2ee6";
  const expectedIvHex = "010203040000bb800000bb79";
  const expectedEncHex =
    "fc224e579d038232da5d7da834c2981a99fdb2fd0e021166010203040000bb800000bb790c00";

  const hkdfKey = await webcrypto.subtle.importKey("raw", material, "HKDF", false, [
    "deriveBits",
    "deriveKey",
  ]);
  const salt = new TextEncoder().encode("LKFrameEncryptionKey");
  const info = new Uint8Array(128);

  const rawKeyBits = await webcrypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    hkdfKey,
    128,
  );
  assert.equal(bytesToHex(new Uint8Array(rawKeyBits)), expectedKeyHex);

  const aesKey = await webcrypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info },
    hkdfKey,
    { name: "AES-GCM", length: 128 },
    false,
    ["encrypt", "decrypt"],
  );

  const iv = new Uint8Array(12);
  const ivView = new DataView(iv.buffer);
  ivView.setUint32(0, ssrc, false);
  ivView.setUint32(4, timestamp, false);
  ivView.setUint32(8, (timestamp - (sendCount % 0xffff)) >>> 0, false);
  assert.equal(bytesToHex(iv), expectedIvHex);

  const aad = opusFrame.slice(0, 1);
  const pt = opusFrame.slice(1);
  const ct = new Uint8Array(
    await webcrypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, aesKey, pt),
  );

  const wire = new Uint8Array(aad.length + ct.length + iv.length + 2);
  wire.set(aad, 0);
  wire.set(ct, aad.length);
  wire.set(iv, aad.length + ct.length);
  wire[wire.length - 2] = 12;
  wire[wire.length - 1] = keyIndex;
  assert.equal(bytesToHex(wire), expectedEncHex);

  // Decrypt the exact Rust ciphertext bytes in WebCrypto.
  const rustWire = hexToBytes(expectedEncHex);
  const rustPlain = new Uint8Array(
    await webcrypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: rustWire.slice(rustWire.length - 14, rustWire.length - 2),
        additionalData: rustWire.slice(0, 1),
      },
      aesKey,
      rustWire.slice(1, rustWire.length - 14),
    ),
  );
  assert.equal(bytesToHex(rustPlain), bytesToHex(pt));
});

test("selectAudioTransportBackend defaults to native-audio when ready and falls back safely", () => {
  assert.equal(DEFAULT_PREFERENCES.prefer_native_audio, true);
  assert.equal(DEFAULT_PREFERENCES.native_audio_default_v1, true);

  const foundationStatus: NativeAudioEngineStatusDto = {
    ready_for_calls: false,
    sframe_supported: true,
    direct_ptt_gate: true,
    dsp_supported: true,
    transport_backend: "sframe-foundation-js-fallback",
    audio_backend: "pipewire",
    detected_libraries: [],
    notes: [],
  };
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: false }, foundationStatus),
    "livekit-js",
  );

  const readyStatus: NativeAudioEngineStatusDto = {
    ...foundationStatus,
    ready_for_calls: true,
  };
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: false, hasVideo: false }, readyStatus),
    "livekit-js",
  );
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: true }, readyStatus),
    "livekit-js",
  );
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: false }, readyStatus),
    "native-audio",
  );
});

test("Desktop LiveKitJsMediaTransport routes audio-only calls through native engine and hands off on camera", async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  let channelRef: { onmessage: (msg: NativeAudioEventDto) => void } | null = null;
  let lkLoadedCount = 0;
  let jsConnectOpts: Record<string, unknown> | null = null;

  const readyStatus: NativeAudioEngineStatusDto = {
    ready_for_calls: true,
    sframe_supported: true,
    direct_ptt_gate: true,
    dsp_supported: true,
    transport_backend: "livekit-rust-sframe-v1",
    audio_backend: "pipewire",
    detected_libraries: [],
    notes: [],
  };

  const transport = new LiveKitJsMediaTransport({
    invokeFn: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ cmd, args });
      if (cmd === "media_native_audio_connect") {
        return {
          connected: true,
          e2ee_enabled: true,
          mic_enabled: true,
          local_identity: "alice",
          local_name: "Alice",
          backend: "livekit-rust-sframe-v1",
          session_id: "sess-1",
          warnings: [],
        } as T;
      }
      return undefined as T;
    },
    createChannel: <T>() => {
      const ch = { onmessage: (_msg: T) => {} };
      channelRef = ch as unknown as { onmessage: (msg: NativeAudioEventDto) => void };
      return ch;
    },
    getNativeAudioStatus: async () => readyStatus,
    createWorker: () => ({ addEventListener() {}, terminate() {} }) as unknown as Worker,
    lkLoader: async () => {
      lkLoadedCount += 1;
      return {
        isE2EESupported: () => true,
        ExternalE2EEKeyProvider: class {
          async setKey() {}
        },
        Room: class {
          localParticipant = {
            identity: "alice",
            name: "Alice",
            trackPublications: new Map(),
            async setMicrophoneEnabled() {},
            async setCameraEnabled() {},
            async publishTrack() {},
            async unpublishTrack() {},
          };
          remoteParticipants = new Map();
          on() {}
          async setE2EEEnabled() {}
          async connect(url: string, _tok: string, opts?: Record<string, unknown>) {
            jsConnectOpts = { url, ...(opts ?? {}) };
          }
          async disconnect() {}
          async switchActiveDevice() {}
        },
        RoomEvent: {
          ParticipantConnected: "pc",
          ParticipantDisconnected: "pd",
          TrackSubscribed: "ts",
          TrackUnsubscribed: "tu",
          Disconnected: "disc",
        },
      };
    },
    audioOutputOps: {
      listOutputs: async () => [],
      applyOutput: async () => {},
    },
  });

  const mek = new Uint8Array(32).fill(0x42);
  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Hearth",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "header.payload.signature",
    mek,
    startWithVideo: false,
    preferNativeAudio: true,
    relayOnly: true,
    relayIceServers: [{ urls: ["stun:stun.example.org:3478", "turn:turn.example.org:3478"], username: "u", credential: "p" }],
  });

  assert.equal(lkLoadedCount, 0, "native audio must bypass WebView livekit-client");
  assert.equal(transport.isNativeAudioActive(), true);
  assert.equal(transport.getState().status, "connected");
  assert.equal(transport.getState().e2eeActive, true);
  assert.equal(mek.every((b) => b === 0), true, "caller MEK should be zeroized");

  const connectCall = calls.find((c) => c.cmd === "media_native_audio_connect");
  assert.ok(connectCall);
  const relayList = (connectCall.args?.params as { relay_ice_servers: Array<{ urls: string[] }> }).relay_ice_servers;
  assert.deepEqual(relayList.map((r) => r.urls), [["turn:turn.example.org:3478"]]);

  // Process channel events
  assert.ok(channelRef);
  channelRef!.onmessage({
    type: "participant_snapshot",
    participants: [
      { identity: "alice", name: "Alice", is_local: true, muted: false, speaking: false, has_video: false, has_screen_share: false },
      { identity: "bob", name: "Bob", is_local: false, muted: false, speaking: false, has_video: false, has_screen_share: false },
    ],
  });
  assert.equal(transport.getState().participants.length, 2);

  channelRef!.onmessage({ type: "active_speakers", identities: ["bob"] });
  assert.equal(transport.getSpeakingIds().has("bob"), true);

  channelRef!.onmessage({ type: "mic_state", enabled: false, speaking: false });
  assert.equal(transport.getState().micEnabled, false);

  // Route controls to native commands
  await transport.setMicEnabled(true);
  transport.setDeafened(true);
  transport.setParticipantVolume("bob", 1.5);
  transport.setParticipantMuted("bob", true);
  await transport.switchInputDevice("mic-1", "USB Mic");
  await transport.switchOutputDevice("spk-1", "Headphones");
  const rotatedMek = new Uint8Array(32).fill(0x99);
  await transport.updateSFrameKey(rotatedMek);
  assert.equal(rotatedMek.every((b) => b === 0), true);

  // Verify PTT sync updates UI state without sending media_native_audio_set_mic
  const setMicCountBeforePtt = calls.filter((c) => c.cmd === "media_native_audio_set_mic").length;
  transport.syncNativePttPressed(false);
  assert.equal(transport.getState().micEnabled, false);
  assert.equal(
    calls.filter((c) => c.cmd === "media_native_audio_set_mic").length,
    setMicCountBeforePtt,
  );

  for (const expectedCmd of [
    "media_native_audio_set_mic",
    "media_native_audio_set_deafened",
    "media_native_audio_set_participant_gain",
    "media_native_audio_set_input_device",
    "media_native_audio_set_output_device",
    "media_native_audio_update_sframe_key",
  ]) {
    assert.ok(calls.some((c) => c.cmd === expectedCmd), `missing IPC call ${expectedCmd}`);
  }

  // Enabling camera hands off cleanly from native audio to WebView JS livekit-client.
  await transport.setCamEnabled(true);
  assert.equal(transport.isNativeAudioActive(), false);
  assert.equal(lkLoadedCount, 1);
  assert.ok(jsConnectOpts);
  assert.ok(calls.some((c) => c.cmd === "media_native_audio_disconnect"));

  await transport.disconnect();
});

test("Desktop LiveKitJsMediaTransport fails closed when relayOnly has no TURN server in native-audio mode", async () => {
  let connectInvoked = false;
  const readyStatus: NativeAudioEngineStatusDto = {
    ready_for_calls: true,
    sframe_supported: true,
    direct_ptt_gate: true,
    dsp_supported: true,
    transport_backend: "livekit-rust-sframe-v1",
    audio_backend: "pipewire",
    detected_libraries: [],
    notes: [],
  };
  const transport = new LiveKitJsMediaTransport({
    invokeFn: async <T>(cmd: string): Promise<T> => {
      if (cmd === "media_native_audio_connect") connectInvoked = true;
      return undefined as T;
    },
    getNativeAudioStatus: async () => readyStatus,
    lkLoader: async () => {
      throw new Error("lkLoader must not be called");
    },
  });

  await assert.rejects(
    () =>
      transport.connect({
        mode: "dm_call",
        accountKey: "acc1",
        channelId: "dm1",
        dmId: "dm1",
        callId: "c1",
        title: "Bob",
        serverUrl: "https://example.org",
        livekitUrl: "wss://lk.example.org/rtc",
        token: "header.payload.signature",
        mek: new Uint8Array(32).fill(7),
        startWithVideo: false,
        preferNativeAudio: true,
        relayOnly: true,
        relayIceServers: [{ urls: ["stun:stun.example.org:3478"] }],
      }),
    /TURN\/TURNS/,
  );
  assert.equal(connectInvoked, false);
});

test("Native audio buffers early participant_snapshot, seeds local participant, and auto-hands off on remote video or screen watch", async () => {
  const readyStatus: NativeAudioEngineStatusDto = {
    ready_for_calls: true,
    sframe_supported: true,
    direct_ptt_gate: true,
    dsp_supported: true,
    transport_backend: "livekit-rust-sframe-v1",
    audio_backend: "pipewire",
    detected_libraries: [],
    notes: [],
  };

  let channelRef: { onmessage: (msg: NativeAudioEventDto) => void } | null = null;
  let jsConnectCount = 0;
  let refreshJoinCalls = 0;
  let lastJsToken = "";
  let nativeDisconnectCount = 0;

  const transport = new LiveKitJsMediaTransport({
    invokeFn: async <T>(cmd: string): Promise<T> => {
      if (cmd === "media_native_audio_connect") {
        // Emit an early participant_snapshot before connect returns!
        channelRef?.onmessage({
          type: "participant_snapshot",
          participants: [
            { identity: "alice", name: "Alice", is_local: true, muted: false, speaking: false, has_video: false, has_screen_share: false },
          ],
        });
        return {
          connected: true,
          e2ee_enabled: true,
          mic_enabled: true,
          local_identity: "alice",
          local_name: "Alice",
          backend: "livekit-rust-sframe-v1",
          session_id: "sess-buf",
          warnings: [],
        } as T;
      }
      if (cmd === "media_native_audio_disconnect") {
        nativeDisconnectCount += 1;
      }
      return undefined as T;
    },
    createChannel: <T>() => {
      const ch = { onmessage: (_msg: T) => {} };
      channelRef = ch as unknown as { onmessage: (msg: NativeAudioEventDto) => void };
      return ch;
    },
    getNativeAudioStatus: async () => readyStatus,
    createWorker: () => ({ addEventListener() {}, terminate() {} }) as unknown as Worker,
    lkLoader: async () => ({
      isE2EESupported: () => true,
      ExternalE2EEKeyProvider: class {
        async setKey() {}
      },
      Room: class {
        localParticipant = {
          identity: "alice",
          name: "Alice",
          trackPublications: new Map(),
          async setMicrophoneEnabled() {},
          async setCameraEnabled() {},
          async publishTrack() {},
          async unpublishTrack() {},
        };
        remoteParticipants = new Map();
        on() {}
        async setE2EEEnabled() {}
        async connect(_url: string, tok: string) {
          jsConnectCount += 1;
          lastJsToken = tok;
        }
        async disconnect() {}
        async switchActiveDevice() {}
      },
      RoomEvent: {
        ParticipantConnected: "pc",
        ParticipantDisconnected: "pd",
        TrackSubscribed: "ts",
        TrackUnsubscribed: "tu",
        Disconnected: "disc",
      },
    }),
    audioOutputOps: {
      listOutputs: async () => [],
      applyOutput: async () => {},
    },
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "initial-tok",
    mek: new Uint8Array(32).fill(0x21),
    startWithVideo: false,
    preferNativeAudio: true,
    roomApi: {
      refreshJoin: async () => {
        refreshJoinCalls += 1;
        return { livekitUrl: "wss://lk.example.org/rtc", token: "refreshed-tok" };
      },
    },
  });

  assert.equal(transport.isNativeAudioActive(), true);
  assert.equal(transport.getState().participants.length, 1);
  assert.equal(transport.getState().participants[0].identity, "alice");

  // Remote participant turns on video -> auto handoff once (duplicate snapshots don't double-handoff).
  channelRef!.onmessage({
    type: "participant_snapshot",
    participants: [
      { identity: "alice", name: "Alice", is_local: true, muted: false, speaking: false, has_video: false, has_screen_share: false },
      { identity: "bob", name: "Bob", is_local: false, muted: false, speaking: false, has_video: true, has_screen_share: false },
    ],
  });
  channelRef!.onmessage({
    type: "participant_snapshot",
    participants: [
      { identity: "alice", name: "Alice", is_local: true, muted: false, speaking: false, has_video: false, has_screen_share: false },
      { identity: "bob", name: "Bob", is_local: false, muted: false, speaking: false, has_video: true, has_screen_share: false },
    ],
  });

  // Allow microtasks for async handoffNativeToJs to complete.
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(transport.isNativeAudioActive(), false);
  assert.equal(refreshJoinCalls, 1);
  assert.equal(jsConnectCount, 1);
  assert.equal(lastJsToken, "refreshed-tok");
  assert.equal(nativeDisconnectCount, 1);
  await transport.disconnect();
});

test("Native audio falls back to livekit-js on local runtime error and preserves local seed without snapshot", async () => {
  const readyStatus: NativeAudioEngineStatusDto = {
    ready_for_calls: true,
    sframe_supported: true,
    direct_ptt_gate: true,
    dsp_supported: true,
    transport_backend: "livekit-rust-sframe-v1",
    audio_backend: "pipewire",
    detected_libraries: [],
    notes: [],
  };

  let shouldFailLocal = true;
  let jsConnected = 0;

  const transport = new LiveKitJsMediaTransport({
    invokeFn: async <T>(cmd: string): Promise<T> => {
      if (cmd === "media_native_audio_connect") {
        if (shouldFailLocal) {
          throw new Error("cpal stream init failed");
        }
        return {
          connected: true,
          e2ee_enabled: true,
          mic_enabled: true,
          local_identity: "me",
          local_name: "Michael",
          backend: "livekit-rust-sframe-v1",
          session_id: "sess-seed",
          warnings: [],
        } as T;
      }
      return undefined as T;
    },
    createChannel: <T>() => ({ onmessage: (_msg: T) => {} }),
    getNativeAudioStatus: async () => readyStatus,
    createWorker: () => ({ addEventListener() {}, terminate() {} }) as unknown as Worker,
    lkLoader: async () => ({
      isE2EESupported: () => true,
      ExternalE2EEKeyProvider: class {
        async setKey() {}
      },
      Room: class {
        localParticipant = {
          identity: "me",
          name: "Michael",
          trackPublications: new Map(),
          async setMicrophoneEnabled() {},
          async setCameraEnabled() {},
          async publishTrack() {},
          async unpublishTrack() {},
        };
        remoteParticipants = new Map();
        on() {}
        async setE2EEEnabled() {}
        async connect() {
          jsConnected += 1;
        }
        async disconnect() {}
        async switchActiveDevice() {}
      },
      RoomEvent: {
        ParticipantConnected: "pc",
        ParticipantDisconnected: "pd",
        TrackSubscribed: "ts",
        TrackUnsubscribed: "tu",
        Disconnected: "disc",
      },
    }),
    audioOutputOps: {
      listOutputs: async () => [],
      applyOutput: async () => {},
    },
  });

  // Local device error falls back cleanly to livekit-js using preserved MEK.
  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "tok",
    mek: new Uint8Array(32).fill(0x33),
    preferNativeAudio: true,
  });
  assert.equal(transport.isNativeAudioActive(), false);
  assert.equal(jsConnected, 1);
  assert.equal(transport.getState().status, "connected");
  await transport.disconnect();

  // When native succeeds with no snapshot event yet, local participant is seeded from result DTO.
  shouldFailLocal = false;
  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "tok",
    mek: new Uint8Array(32).fill(0x34),
    preferNativeAudio: true,
  });
  assert.equal(transport.isNativeAudioActive(), true);
  assert.equal(transport.getState().participants.length, 1);
  assert.equal(transport.getState().participants[0].identity, "me");
  assert.equal(transport.getState().participants[0].name, "Michael");
  await transport.disconnect();
});

function buildCfvfPacket(
  kind: number,
  identity: string,
  width: number,
  height: number,
  rgba: Uint8Array,
): Uint8Array {
  const idBytes = new TextEncoder().encode(identity);
  const out = new Uint8Array(CFVF_HEADER_LEN + idBytes.length + rgba.length);
  out[0] = 0x43; // C
  out[1] = 0x46; // F
  out[2] = 0x56; // V
  out[3] = 0x46; // F
  out[4] = kind;
  out[5] = 0; // RGBA8888
  out[6] = idBytes.length & 0xff;
  out[7] = (idBytes.length >> 8) & 0xff;
  out[8] = width & 0xff;
  out[9] = (width >> 8) & 0xff;
  out[10] = height & 0xff;
  out[11] = (height >> 8) & 0xff;
  out.set(idBytes, CFVF_HEADER_LEN);
  out.set(rgba, CFVF_HEADER_LEN + idBytes.length);
  return out;
}

test("selectAudioTransportBackend routes video calls to native engine when video_supported is true", () => {
  const nativeVideoStatus: NativeAudioEngineStatusDto = {
    ready_for_calls: true,
    sframe_supported: true,
    video_supported: true,
    direct_ptt_gate: true,
    dsp_supported: true,
    transport_backend: "livekit-rust-sframe-v1",
    audio_backend: "pipewire",
    detected_libraries: [],
    notes: [],
  };
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: true }, nativeVideoStatus),
    "native-audio",
  );
  assert.equal(
    selectAudioTransportBackend({ preferNativeAudio: true, hasVideo: false }, nativeVideoStatus),
    "native-audio",
  );
  assert.equal(
    selectAudioTransportBackend(
      { preferNativeAudio: true, hasVideo: true },
      { ...nativeVideoStatus, video_supported: false },
    ),
    "livekit-js",
  );
});

test("decodeCfvfFrame parses camera/screen packets and rejects malformed inputs", () => {
  const rgba = new Uint8Array(4 * 2 * 4);
  rgba.set([255, 0, 128, 255], 0);
  const camPkt = buildCfvfPacket(0, "bob", 4, 2, rgba);
  const decodedCam = decodeCfvfFrame(camPkt);
  assert.ok(decodedCam);
  assert.equal(decodedCam.kind, "camera");
  assert.equal(decodedCam.identity, "bob");
  assert.equal(decodedCam.width, 4);
  assert.equal(decodedCam.height, 2);
  assert.equal(decodedCam.rgba.byteLength, 32);
  assert.equal(decodedCam.rgba.buffer.byteLength, 32);
  assert.deepEqual(Array.from(decodedCam.rgba.subarray(0, 4)), [255, 0, 128, 255]);

  const scrPkt = buildCfvfPacket(1, "alice", 4, 2, rgba);
  assert.equal(decodeCfvfFrame(scrPkt.buffer)?.kind, "screen");

  // Bad magic
  const badMagic = camPkt.slice();
  badMagic[0] = 0x58;
  assert.equal(decodeCfvfFrame(badMagic), null);
  // Truncated
  assert.equal(decodeCfvfFrame(camPkt.subarray(0, camPkt.length - 1)), null);
  // Bad kind
  const badKind = camPkt.slice();
  badKind[4] = 9;
  assert.equal(decodeCfvfFrame(badKind), null);
  // Bad format
  const badFmt = camPkt.slice();
  badFmt[5] = 2;
  assert.equal(decodeCfvfFrame(badFmt), null);
  // Odd dimensions
  const oddDim = buildCfvfPacket(0, "bob", 3, 2, new Uint8Array(3 * 2 * 4));
  assert.equal(decodeCfvfFrame(oddDim), null);

  assert.deepEqual(computeEvenScaledDimensions(1920, 1080, 640, 360), { width: 640, height: 360 });
  const oddScaled = computeEvenScaledDimensions(1001, 777, 640, 360);
  assert.equal(oddScaled.width % 2, 0);
  assert.equal(oddScaled.height % 2, 0);
});

test("Native video engine keeps camera, screen share, remote video, and reconnect events on native", async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  let eventChannelRef: { onmessage: (msg: NativeAudioEventDto) => void } | null = null;
  let videoChannelRef: { onmessage: (raw: ArrayBuffer | Uint8Array | number[]) => void } | null = null;
  let lkLoadedCount = 0;

  const nativeVideoStatus: NativeAudioEngineStatusDto = {
    ready_for_calls: true,
    sframe_supported: true,
    video_supported: true,
    direct_ptt_gate: true,
    dsp_supported: true,
    transport_backend: "livekit-rust-sframe-v1",
    audio_backend: "pipewire",
    detected_libraries: [],
    notes: [],
  };

  const makeMockTrack = (id: string, width = 640, height = 360) => ({
    id,
    kind: "video",
    readyState: "live",
    stopped: false,
    stop() {
      this.stopped = true;
      this.readyState = "ended";
    },
    getSettings: () => ({ width, height }),
    addEventListener() {},
    removeEventListener() {},
  });

  const camTrack = makeMockTrack("cam-1", 640, 360);
  const screenTrack = makeMockTrack("scr-1", 1280, 720);

  let channelIdx = 0;
  const transport = new LiveKitJsMediaTransport({
    invokeFn: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ cmd, args });
      if (cmd === "media_native_audio_connect") {
        return {
          connected: true,
          e2ee_enabled: true,
          mic_enabled: true,
          local_identity: "alice",
          local_name: "Alice",
          backend: "livekit-rust-sframe-v1",
          session_id: "sess-vid",
          warnings: [],
        } as T;
      }
      return undefined as T;
    },
    createChannel: <T>() => {
      const idx = channelIdx++;
      const ch = { onmessage: (_msg: T) => {} };
      if (idx === 0) {
        eventChannelRef = ch as unknown as { onmessage: (msg: NativeAudioEventDto) => void };
      } else {
        videoChannelRef = ch as unknown as {
          onmessage: (raw: ArrayBuffer | Uint8Array | number[]) => void;
        };
      }
      return ch;
    },
    getNativeAudioStatus: async () => nativeVideoStatus,
    getUserMedia: async () =>
      ({
        getVideoTracks: () => [camTrack],
        getAudioTracks: () => [],
        getTracks: () => [camTrack],
      }) as unknown as MediaStream,
    getDisplayMedia: async () =>
      ({
        getVideoTracks: () => [screenTrack],
        getAudioTracks: () => [],
        getTracks: () => [screenTrack],
      }) as unknown as MediaStream,
    lkLoader: async () => {
      lkLoadedCount += 1;
      throw new Error("livekit-client must not be loaded when native video is supported");
    },
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "tok",
    mek: new Uint8Array(32).fill(0x55),
    startWithVideo: false,
    preferNativeAudio: true,
  });

  assert.equal(transport.isNativeAudioActive(), true);
  assert.equal(lkLoadedCount, 0);
  assert.ok(videoChannelRef, "onVideoFrame channel should be attached");
  const attachIdx = calls.findIndex((c) => c.cmd === "media_native_video_attach_channel");
  const connectIdx = calls.findIndex((c) => c.cmd === "media_native_audio_connect");
  assert.ok(attachIdx >= 0 && connectIdx > attachIdx, "attach_channel must run before connect");

  // Reconnecting & reconnected native events update status accurately.
  eventChannelRef!.onmessage({ type: "reconnecting" });
  assert.equal(transport.getState().status, "reconnecting");
  eventChannelRef!.onmessage({ type: "reconnected" });
  assert.equal(transport.getState().status, "connected");

  // Camera stays on native with instant local track and zero handoff.
  await transport.setCamEnabled(true);
  assert.equal(transport.isNativeAudioActive(), true);
  assert.equal(lkLoadedCount, 0);
  assert.equal(transport.getState().camEnabled, true);
  assert.equal(transport.getState().participants[0].videoTrack, camTrack as unknown as MediaStreamTrack);
  assert.ok(
    calls.some(
      (c) => c.cmd === "media_native_video_start" && c.args?.kind === "camera",
    ),
  );

  // Remote participant turns on video -> stays on native (no JS handoff).
  eventChannelRef!.onmessage({
    type: "participant_snapshot",
    participants: [
      { identity: "alice", name: "Alice", is_local: true, muted: false, speaking: false, has_video: true, has_screen_share: false },
      { identity: "bob", name: "Bob", is_local: false, muted: false, speaking: false, has_video: true, has_screen_share: true },
    ],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(transport.isNativeAudioActive(), true);
  assert.equal(lkLoadedCount, 0);
  // Local video track preserved across snapshot updates.
  assert.equal(transport.getState().participants[0].videoTrack, camTrack as unknown as MediaStreamTrack);

  // Remote video CFVF frame dispatches directly to listener without JS handoff.
  const receivedFrames: DecodedCfvfFrame[] = [];
  const unsub = transport.onNativeVideoFrame("bob", "camera", (f) => receivedFrames.push(f));
  const rgba = new Uint8Array(4 * 2 * 4).fill(0xab);
  videoChannelRef!.onmessage(buildCfvfPacket(0, "bob", 4, 2, rgba));
  assert.equal(receivedFrames.length, 1);
  assert.equal(receivedFrames[0].identity, "bob");
  assert.equal(receivedFrames[0].kind, "camera");
  unsub();

  // Watching remote screen invokes native subscription command instead of JS handoff.
  transport.setScreenWatched("bob", true);
  assert.equal(transport.isNativeAudioActive(), true);
  assert.equal(
    calls.some(
      (c) =>
        c.cmd === "media_native_video_set_subscription" &&
        c.args?.participantId === "bob" &&
        c.args?.kind === "screen" &&
        c.args?.subscribed === true,
    ),
    true,
  );
  assert.equal(transport.getState().participants[1].screenWatched, true);

  // Local screen share stays on native.
  const started = await transport.startScreenShare({ preset: "720p30" });
  assert.equal(started, true);
  assert.equal(transport.isNativeAudioActive(), true);
  assert.equal(lkLoadedCount, 0);
  assert.equal(transport.getState().screenSharing, true);
  assert.ok(
    calls.some(
      (c) => c.cmd === "media_native_video_start" && c.args?.kind === "screen",
    ),
  );

  await transport.stopScreenShare();
  assert.equal(transport.getState().screenSharing, false);
  assert.ok(
    calls.some(
      (c) => c.cmd === "media_native_video_stop" && c.args?.kind === "screen",
    ),
  );

  await transport.setCamEnabled(false);
  assert.equal(transport.getState().camEnabled, false);
  assert.ok(
    calls.some(
      (c) => c.cmd === "media_native_video_stop" && c.args?.kind === "camera",
    ),
  );

  await transport.disconnect();
});

test("JS fallback passes disableIceLite and disables noiseSuppression on Linux WebKitGTK", async () => {
  let capturedRoomOpts: Record<string, unknown> | null = null;
  let capturedConnectOpts: Record<string, unknown> | null = null;
  let capturedMicOpts: Record<string, unknown> | undefined;

  const transport = new LiveKitJsMediaTransport({
    getPlatform: async () => "linux",
    getNativeAudioStatus: async () => null,
    createWorker: () => ({ addEventListener() {}, terminate() {} }) as unknown as Worker,
    audioOutputOps: {
      listOutputs: async () => [],
      applyOutput: async () => {},
    },
    lkLoader: async () => ({
      isE2EESupported: () => true,
      ExternalE2EEKeyProvider: class {
        async setKey() {}
      },
      Room: class {
        localParticipant = {
          identity: "alice",
          name: "Alice",
          trackPublications: new Map(),
          async setMicrophoneEnabled(_enabled: boolean, opts?: Record<string, unknown>) {
            capturedMicOpts = opts;
          },
          async setCameraEnabled() {},
          async publishTrack() {},
          async unpublishTrack() {},
        };
        remoteParticipants = new Map();
        constructor(opts: Record<string, unknown>) {
          capturedRoomOpts = opts;
        }
        on() {}
        async setE2EEEnabled() {}
        async connect(_url: string, _tok: string, opts?: Record<string, unknown>) {
          capturedConnectOpts = opts ?? null;
        }
        async disconnect() {}
        async switchActiveDevice() {}
      },
      RoomEvent: {
        ParticipantConnected: "pc",
        ParticipantDisconnected: "pd",
        TrackSubscribed: "ts",
        TrackUnsubscribed: "tu",
        Disconnected: "disc",
      },
    }),
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch1",
    title: "Lounge",
    serverUrl: "https://example.org",
    livekitUrl: "wss://lk.example.org/rtc",
    token: "tok",
    mek: new Uint8Array(32).fill(0x77),
    preferNativeAudio: false,
  });

  assert.ok(capturedConnectOpts);
  assert.equal((capturedConnectOpts as Record<string, unknown>).disableIceLite, true);
  assert.equal(
    ((capturedRoomOpts as Record<string, unknown>)?.audioCaptureDefaults as { noiseSuppression?: boolean })
      ?.noiseSuppression,
    false,
  );
  assert.equal(capturedMicOpts?.noiseSuppression, false);

  await transport.disconnect();
});
