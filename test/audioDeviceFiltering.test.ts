import assert from "node:assert/strict";
import test from "node:test";
import {
  buildEnumeratedMediaDevices,
  isNonEndpointAudioDevice,
  LiveKitJsMediaTransport,
} from "../src/services/mediaTransport.ts";

const SCREENSHOT_NOISE_DEVICES = [
  { id: "null", label: "Discard all samples (playback) or generate zero samples (capture)" },
  { id: "lavrate", label: "Rate Converter Plugin Using Libav/FFmpeg Library" },
  { id: "samplerate", label: "Rate Converter Plugin Using Samplerate Library" },
  { id: "speexrate", label: "Rate Converter Plugin Using Speex Resampler" },
  { id: "jack", label: "JACK Audio Connection Kit" },
  { id: "oss", label: "Open Sound System" },
  { id: "pipewire", label: "PipeWire Sound Server" },
  { id: "pulse", label: "PulseAudio Sound Server" },
  { id: "speex", label: "Plugin using Speex DSP (resample, agc, denoise, echo, dereverb)" },
  { id: "upmix", label: "Plugin for channel upmix (4,6,8)" },
  { id: "vdownmix", label: "Plugin for channel downmix (stereo) with a simple spacialization" },
  { id: "default", label: "Default ALSA Output (currently PipeWire Media Server)" },
  { id: "alsa_output.pci-0000_00_1f.3.analog-stereo.monitor", label: "Monitor of Built-in Audio Analog Stereo" },
  { id: "auto_null", label: "Dummy Output" },
  { id: "default", label: "Default" },
  { id: "communications", label: "Communications" },
  { id: "dmix:CARD=PCH,DEV=0", label: "HDA Intel PCH, ALC1220 Analog" },
  { id: "dsnoop:CARD=PCH,DEV=0", label: "HDA Intel PCH, ALC1220 Analog" },
  { id: "surround40:CARD=PCH,DEV=0", label: "HDA Intel PCH, ALC1220 Analog" },
];

test("isNonEndpointAudioDevice rejects ALSA plugins, servers, converters, monitors, dummy, and aliases", () => {
  for (const item of SCREENSHOT_NOISE_DEVICES) {
    assert.equal(
      isNonEndpointAudioDevice(item.id, item.label),
      true,
      `expected noise device to be filtered: ${item.id} / ${item.label}`,
    );
  }
  assert.equal(isNonEndpointAudioDevice("alsa_input.usb-Shure_MV7-00.mono-fallback", "Shure MV7"), false);
  assert.equal(isNonEndpointAudioDevice("alsa_output.pci-0000_00_1f.3.analog-stereo", "Built-in Audio Analog Stereo"), false);
  assert.equal(isNonEndpointAudioDevice("bluez_output.AA_BB_CC.a2dp-sink", "Sony WH-1000XM5"), false);
});

test("buildEnumeratedMediaDevices keeps only real endpoints and drops unlabelled Microphone 1 when named devices exist", () => {
  const result = buildEnumeratedMediaDevices({
    navDevices: [
      { deviceId: "nav-unlabelled-1", label: "", kind: "audioinput" },
      { deviceId: "default", label: "Default", kind: "audioinput" },
      { deviceId: "nav-cam-default", label: "Default", kind: "videoinput" },
      { deviceId: "nav-cam-1", label: "Logitech Brio", kind: "videoinput" },
    ],
    nativeOutputs: [
      { id: "auto_null", label: "Dummy Output", is_default: false },
      { id: "alsa_output.desk", label: "Desk Speakers", is_default: true },
    ],
    nativeAudioDevices: {
      inputs: [
        ...SCREENSHOT_NOISE_DEVICES.map((d) => ({ ...d, is_default: false })),
        { id: "alsa_input.usb-Yeti", label: "Blue Yeti", is_default: true },
        { id: "hw:CARD=0,DEV=0", label: "Blue Yeti", is_default: false },
      ],
      outputs: [
        ...SCREENSHOT_NOISE_DEVICES.map((d) => ({ ...d, is_default: false })),
        { id: "alsa_output.desk", label: "Desk Speakers", is_default: true },
        { id: "bluez_output.headphones", label: "Wireless Headphones", is_default: false },
      ],
    },
  });

  assert.deepEqual(result.audioInputs, [
    { deviceId: "alsa_input.usb-Yeti", label: "Blue Yeti", kind: "audioinput" },
  ]);
  assert.deepEqual(result.audioOutputs, [
    { deviceId: "alsa_output.desk", label: "Desk Speakers", kind: "audiooutput" },
    { deviceId: "bluez_output.headphones", label: "Wireless Headphones", kind: "audiooutput" },
  ]);
  assert.deepEqual(result.videoInputs, [
    { deviceId: "nav-cam-1", label: "Logitech Brio", kind: "videoinput" },
  ]);
});

test("buildEnumeratedMediaDevices preserves fallback numbering when no labelled devices exist", () => {
  const result = buildEnumeratedMediaDevices({
    navDevices: [
      { deviceId: "mic-raw-1", label: "", kind: "audioinput" },
      { deviceId: "spk-raw-1", label: "", kind: "audiooutput" },
      { deviceId: "cam-raw-1", label: "", kind: "videoinput" },
    ],
    nativeOutputs: [],
    nativeAudioDevices: null,
  });

  assert.deepEqual(result.audioInputs, [
    { deviceId: "mic-raw-1", label: "Microphone 1", kind: "audioinput" },
  ]);
  assert.deepEqual(result.audioOutputs, [
    { deviceId: "spk-raw-1", label: "Speaker 1", kind: "audiooutput" },
  ]);
  assert.deepEqual(result.videoInputs, [
    { deviceId: "cam-raw-1", label: "Camera 1", kind: "videoinput" },
  ]);
});

test("LiveKitJsMediaTransport.enumerateDevices filters ALSA noise returned by Tauri invoke", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { __TAURI_INTERNALS__: {} };
  try {
    const transport = new LiveKitJsMediaTransport({
      enumerateNavigatorDevices: async () => [
        { deviceId: "unlabelled-mic", label: "", kind: "audioinput" } as MediaDeviceInfo,
      ],
      audioOutputOps: {
        listOutputs: async () => [
          { id: "auto_null", label: "Dummy Output", is_default: false },
          { id: "alsa_output.speakers", label: "Studio Monitors", is_default: true },
        ],
        applyOutput: async () => 0,
      },
      invokeFn: async <T>(cmd: string) => {
        if (cmd === "media_native_audio_list_devices") {
          return {
            inputs: [
              ...SCREENSHOT_NOISE_DEVICES.map((d) => ({ ...d, is_default: false })),
              { id: "alsa_input.usb-mic", label: "USB Podcast Mic", is_default: true },
            ],
            outputs: [
              ...SCREENSHOT_NOISE_DEVICES.map((d) => ({ ...d, is_default: false })),
              { id: "alsa_output.speakers", label: "Studio Monitors", is_default: true },
            ],
          } as T;
        }
        throw new Error(`Unexpected invoke command: ${cmd}`);
      },
    });

    const devices = await transport.enumerateDevices();
    assert.deepEqual(devices.audioInputs, [
      { deviceId: "alsa_input.usb-mic", label: "USB Podcast Mic", kind: "audioinput" },
    ]);
    assert.deepEqual(devices.audioOutputs, [
      { deviceId: "alsa_output.speakers", label: "Studio Monitors", kind: "audiooutput" },
    ]);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});
