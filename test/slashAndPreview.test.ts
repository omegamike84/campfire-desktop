import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { sanitizeDownloadFilename } from "../src/utils/filename.ts";
import { LiveKitJsMediaTransport } from "../src/services/mediaTransport.ts";
import {
  isConversationRowActive,
  isMediaChannelRowActive,
} from "../src/utils/channelSelection.ts";
import {
  executeClientSlashCommand,
  mergeSlashCommands,
  parseChannelCommandsPayload,
} from "../src/utils/slashCommands.ts";

test("parseChannelCommandsPayload parses nested bots[] response and deduplicates", () => {
  const parsed = parseChannelCommandsPayload({
    channel_id: "ch-1",
    bots: [
      {
        bot_user_id: "b-1",
        username: "dicebot",
        display_name: "Dice Bot",
        commands: [
          { name: "/roll", description: "Roll dice" },
          { name: "roll", description: "Duplicate" },
        ],
      },
    ],
    commands: [{ name: "ping", description: "Check latency" }],
  });

  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], {
    name: "roll",
    description: "Roll dice",
    usage: undefined,
    botName: "Dice Bot",
  });
  assert.deepEqual(parsed[1], {
    name: "ping",
    description: "Check latency",
    usage: undefined,
    botName: undefined,
  });
});

test("executeClientSlashCommand handles built-ins, Godot-only notices, and bot overrides", async () => {
  const sent: string[] = [];
  const notices: string[] = [];
  const polls: Array<{ q: string; opts: string[] }> = [];
  const merged = mergeSlashCommands("channel", [
    { name: "status", description: "Bot status", botName: "OpsBot" },
  ]);

  assert.equal(
    await executeClientSlashCommand("/me waves", {
      conversationKind: "channel",
      availableCommands: merged,
      onSendText: async (t) => { sent.push(t); },
      onNotify: (m) => notices.push(m),
    }),
    true,
  );
  assert.deepEqual(sent, ["*waves*"]);

  assert.equal(
    await executeClientSlashCommand("/shrug hello", {
      conversationKind: "channel",
      availableCommands: merged,
      onSendText: async (t) => { sent.push(t); },
    }),
    true,
  );
  assert.equal(sent[1], "hello ¯\\_(ツ)_/¯");

  assert.equal(
    await executeClientSlashCommand("/poll Tea or Coffee? | Tea | Coffee", {
      conversationKind: "channel",
      availableCommands: merged,
      onSendText: async () => {},
      onCreateQuickPoll: async (q, opts) => { polls.push({ q, opts }); },
    }),
    true,
  );
  assert.deepEqual(polls, [{ q: "Tea or Coffee?", opts: ["Tea", "Coffee"] }]);

  assert.equal(
    await executeClientSlashCommand("/toy campfire", {
      conversationKind: "channel",
      availableCommands: merged,
      onSendText: async () => {},
      onNotify: (m) => notices.push(m),
    }),
    true,
  );
  assert.match(notices[notices.length - 1], /Godot Campfire client/i);

  // Bot override passes through to encrypted send.
  assert.equal(
    await executeClientSlashCommand("/status check", {
      conversationKind: "channel",
      availableCommands: merged,
      onSendText: async () => {},
    }),
    false,
  );
});

test("LiveKitJsMediaTransport supports local camera preview when disconnected", async () => {
  let stopped = false;
  const fakeTrack = {
    kind: "video",
    stop: () => { stopped = true; },
  } as unknown as MediaStreamTrack;
  const fakeStream = {
    getVideoTracks: () => [fakeTrack],
  } as unknown as MediaStream;

  const transport = new LiveKitJsMediaTransport({
    getUserMedia: async () => fakeStream,
  });

  await transport.setCamEnabled(true);
  const onState = transport.getState();
  assert.equal(onState.camEnabled, true);
  assert.equal(onState.participants.length, 1);
  assert.equal(onState.participants[0].identity, "local-preview");
  assert.equal(onState.participants[0].videoTrack, fakeTrack);

  await transport.setCamEnabled(false);
  const offState = transport.getState();
  assert.equal(stopped, true);
  assert.equal(offState.camEnabled, false);
  assert.equal(offState.participants.length, 0);
});

test("startScreenShare disables simulcast and retries video-only if display audio fails", async () => {
  const displayCalls: Array<Record<string, unknown>> = [];
  const publishCalls: Array<Record<string, unknown>> = [];
  const fakeVideoTrack = {
    kind: "video",
    stop: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as MediaStreamTrack;
  const fakeStream = {
    getVideoTracks: () => [fakeVideoTrack],
    getAudioTracks: () => [],
    getTracks: () => [fakeVideoTrack],
  } as unknown as MediaStream;

  const fakeRoom = {
    localParticipant: {
      identity: "me",
      name: "Me",
      trackPublications: new Map(),
      setMicrophoneEnabled: async () => {},
      setCameraEnabled: async () => {},
      publishTrack: async (_track: MediaStreamTrack, opts?: Record<string, unknown>) => {
        publishCalls.push(opts ?? {});
      },
      unpublishTrack: async () => {},
    },
    remoteParticipants: new Map(),
    on: () => {},
    connect: async () => {},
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
        constructor() {
          return fakeRoom;
        }
      } as any,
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
        Disconnected: "disc",
      },
      Track: { Source: { ScreenShare: "screen_share", ScreenShareAudio: "screen_share_audio" } },
    }),
    createWorker: () => ({ terminate: () => {}, addEventListener: () => {} } as unknown as Worker),
    getDisplayMedia: async (constraints) => {
      displayCalls.push(constraints as Record<string, unknown>);
      if (constraints.audio) {
        const err = new Error("Audio capture not supported");
        err.name = "NotSupportedError";
        throw err;
      }
      return fakeStream;
    },
  });

  await transport.connect({
    mode: "channel",
    accountKey: "acc",
    channelId: "ch-1",
    title: "Lounge",
    serverUrl: "https://example.com",
    livekitUrl: "wss://example.com/livekit",
    token: "tok",
    mek: new Uint8Array(32).fill(7),
    startMicEnabled: false,
    startWithVideo: false,
  });

  assert.equal(await transport.startScreenShare({ preset: "720p30", includeAudio: true }), true);
  assert.equal(displayCalls.length, 2);
  assert.equal(displayCalls[0].audio, true);
  assert.equal(displayCalls[1].audio, false);
  assert.equal(publishCalls.length, 1);
  assert.equal(publishCalls[0].simulcast, false);
  assert.equal(publishCalls[0].source, "screen_share");
  await transport.disconnect();
});

test("Tauri main.rs allows PermissionKind::DisplayCapture via origin-guarded webview_guard on desktop and pager", () => {
  const desktopMain = fs.readFileSync(
    path.resolve(import.meta.dirname, "../src-tauri/src/main.rs"),
    "utf8",
  );
  const pagerMain = fs.readFileSync(
    path.resolve(import.meta.dirname, "../../campfire-pager/src-tauri/src/main.rs"),
    "utf8",
  );
  const webviewGuard = fs.readFileSync(
    path.resolve(
      import.meta.dirname,
      "../../campfire-sdk/rust/campfire-tauri-core/src/webview_guard.rs",
    ),
    "utf8",
  );
  assert.match(desktopMain, /webview_guard::handle_permission_request/);
  assert.match(pagerMain, /webview_guard::handle_permission_request/);
  assert.match(desktopMain, /webview_guard::apply_webview_guards/);
  assert.match(pagerMain, /webview_guard::apply_webview_guards/);
  assert.match(webviewGuard, /PermissionKind::DisplayCapture\s*=>\s*PermissionResponse::Allow/);
  assert.match(webviewGuard, /is_app_origin/);

  assert.equal(sanitizeDownloadFilename("a\u2019;calc;\u2019.txt"), "a_;calc;_.txt");
  assert.equal(sanitizeDownloadFilename("a\u2018+$(calc)+\u2018.txt"), "a_+_(calc)+_.txt");
});

test("channel selection highlights only one active channel at a time", () => {
  const general = { accountKey: "acc1", channelId: "ch-general" };
  const campfire = { accountKey: "acc1", channelId: "ch-camp" };
  const connectedVideo = {
    status: "connected",
    mode: "channel",
    accountKey: "acc1",
    channelId: "ch-lounge",
  };

  // Text channel selected while no media stage is open.
  assert.equal(
    isConversationRowActive({ ...general, activeConversation: general, showMediaStage: false }),
    true,
  );
  assert.equal(
    isConversationRowActive({ ...campfire, activeConversation: general, showMediaStage: false }),
    false,
  );
  assert.equal(
    isMediaChannelRowActive({
      accountKey: "acc1",
      channelId: "ch-lounge",
      activeConversation: general,
      mediaState: { status: "idle", mode: null, accountKey: null, channelId: null },
      showMediaStage: false,
    }),
    false,
  );

  // Text channel selected -> Video channel joined (showMediaStage: true): only video channel active.
  assert.equal(
    isConversationRowActive({ ...general, activeConversation: general, showMediaStage: true }),
    false,
  );
  assert.equal(
    isMediaChannelRowActive({
      accountKey: "acc1",
      channelId: "ch-lounge",
      activeConversation: general,
      mediaState: connectedVideo,
      showMediaStage: true,
    }),
    true,
  );

  // Video channel connected in background -> user clicks text channel (showMediaStage: false):
  // only the text channel is active; video channel is NOT highlighted.
  assert.equal(
    isConversationRowActive({ ...general, activeConversation: general, showMediaStage: false }),
    true,
  );
  assert.equal(
    isMediaChannelRowActive({
      accountKey: "acc1",
      channelId: "ch-lounge",
      activeConversation: general,
      mediaState: connectedVideo,
      showMediaStage: false,
    }),
    false,
  );

  // Re-focusing the video stage highlights only the video channel again.
  assert.equal(
    isConversationRowActive({ ...general, activeConversation: general, showMediaStage: true }),
    false,
  );
  assert.equal(
    isMediaChannelRowActive({
      accountKey: "acc1",
      channelId: "ch-lounge",
      activeConversation: general,
      mediaState: connectedVideo,
      showMediaStage: true,
    }),
    true,
  );

  // Switching from text channel to campfire highlights only the campfire.
  assert.equal(
    isConversationRowActive({ ...general, activeConversation: campfire, showMediaStage: false }),
    false,
  );
  assert.equal(
    isConversationRowActive({ ...campfire, activeConversation: campfire, showMediaStage: false }),
    true,
  );
});
