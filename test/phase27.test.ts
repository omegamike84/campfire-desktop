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
} from "../src/services/nativeMediaBridge.ts";
import { DEFAULT_PREFERENCES } from "../src/types.ts";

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

test("selectAudioTransportBackend defaults safely to livekit-js and respects opt-in", () => {
  assert.equal(DEFAULT_PREFERENCES.prefer_native_audio, false);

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
