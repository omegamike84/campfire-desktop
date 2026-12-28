import assert from "node:assert/strict";
import test from "node:test";
import { b64Decode, b64Encode } from "@campfire/sdk/browser";
import type { AttachmentMeta, CachedMessage } from "../src/types.ts";
import {
  MAX_ARCHIVE_FILE_BYTES,
  MAX_ARCHIVE_MESSAGES,
  chunkArchiveMessages,
  parseArchiveFile,
  parseDiscordCsv,
  parseDiscordJson,
  parseMatrixJson,
} from "../src/services/archiveImporter.ts";

// Minimal valid 1x1 PNG (IHDR width=1, height=1).
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01,
  0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00,
  0x90, 0x77, 0x53, 0xde,
]);

type InvokeFn = (cmd: string, args?: any, options?: any) => Promise<any>;
let currentInvoke: InvokeFn = async () => undefined;

function installMockWindow(tauri: boolean) {
  const listeners = new Map<string, Array<() => void>>();
  const win: Record<string, any> = {
    addEventListener(type: string, cb: () => void) {
      const list = listeners.get(type) ?? [];
      list.push(cb);
      listeners.set(type, list);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  if (tauri) {
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args?: any, options?: any) => currentInvoke(cmd, args, options),
    };
  }
  (globalThis as any).window = win;
}

installMockWindow(true);

const storeClient = await import("../src/sdk/storeClient.ts");
const { AttachmentCache } = await import("../src/services/fileTransfer.ts");

function makeMsg(accountKey: string, channelId: string, messageId: string, body = "hi"): CachedMessage {
  return {
    account_key: accountKey,
    channel_id: channelId,
    message_id: messageId,
    author_id: "u1",
    author_name: "Alice",
    epoch: 1,
    created_at: "2026-12-28T00:00:00Z",
    edited_at: null,
    reply_to_id: null,
    message_type: "default",
    body_json: JSON.stringify({ body }),
    search_text: body,
    verified: true,
  };
}

function deferred<T = void>() {
  let resolve!: (v: T | PromiseLike<T>) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("archive importer parses Discord JSON/CSV, Matrix JSON, sanitizes, and chunks", () => {
  const dJson = parseDiscordJson(
    JSON.stringify({
      channel: { name: "general" },
      messages: [
        { author: { nickname: "Alice\u202E" }, content: "Hello\u0007 world", timestamp: "2026-01-01T00:00:00Z" },
        { author: { name: "Bob" }, content: "   ", timestamp: "2026-01-01T00:01:00Z" },
      ],
    }),
  );
  assert.equal(dJson.platform, "discord");
  assert.equal(dJson.messages.length, 1);
  assert.equal(dJson.skipped, 1);
  assert.equal(dJson.messages[0].body, "Hello world");
  assert.equal(dJson.messages[0].archived_origin.original_author, "Alice");

  const dCsv = parseDiscordCsv(
    'Author,Date,Content\n"Alice","2026-01-02T00:00:00Z","Quoted, ""hi"""\n"Bob","2026-01-02T00:01:00Z",""',
    "random",
  );
  assert.equal(dCsv.messages.length, 1);
  assert.equal(dCsv.messages[0].body, 'Quoted, "hi"');

  const mJson = parseMatrixJson(
    JSON.stringify({
      room_id: "!abc:example.org",
      chunk: [
        { type: "m.room.member", sender: "@a:example.org", origin_server_ts: 1000, content: {} },
        { type: "m.room.message", sender: "@a:example.org", origin_server_ts: 1700000000000, content: { body: "hi matrix" } },
      ],
    }),
  );
  assert.equal(mJson.platform, "matrix");
  assert.equal(mJson.messages.length, 1);
  assert.equal(mJson.skipped, 1);
  assert.equal(mJson.messages[0].body, "hi matrix");

  assert.equal(parseArchiveFile("export.csv", "Author,Date,Content\nA,2026-01-01,test").platform, "discord");
  const chunks = chunkArchiveMessages(Array.from({ length: 120 }, (_, i) => i), 50);
  assert.deepEqual(chunks.map((c) => c.length), [50, 50, 20]);
});

test("archive importer enforces byte cap, message cap, prototype guard, primitive filtering, and CSV formula neutralization", () => {
  // 10 MiB byte cap
  const oversized = "x".repeat(MAX_ARCHIVE_FILE_BYTES + 1);
  assert.throws(() => parseArchiveFile("big.json", oversized), /maximum allowed size/i);

  // 10k message cap
  const tooMany = Array.from({ length: MAX_ARCHIVE_MESSAGES + 1 }, (_, i) => ({
    author: { name: "A" },
    content: `m${i}`,
    timestamp: "2026-01-01T00:00:00Z",
  }));
  assert.throws(
    () => parseDiscordJson(JSON.stringify({ messages: tooMany })),
    /maximum of 10,000/i,
  );

  // __proto__ / constructor / prototype JSON reviver + non-object root check
  assert.throws(
    () => parseDiscordJson('{"__proto__":{"polluted":true},"messages":[]}'),
    /forbidden object key/i,
  );
  assert.throws(() => parseDiscordJson("[]"), /plain object/i);
  assert.throws(() => parseMatrixJson('"not-an-object"'), /plain object/i);

  // Reject non-string/number primitives in cleanField
  const weird = parseDiscordJson(
    JSON.stringify({
      messages: [
        { author: { name: { evil: true } }, content: "ok", timestamp: false },
        { author: { name: "Bob" }, content: true, timestamp: "2026-01-01T00:00:00Z" },
      ],
    }),
  );
  assert.equal(weird.messages.length, 1);
  assert.equal(weird.messages[0].archived_origin.original_author, "Unknown");
  assert.equal(weird.messages[0].archived_origin.original_timestamp, new Date(0).toISOString());

  // CSV formula neutralization
  const formulaCsv = parseDiscordCsv(
    'Author,Date,Content\n"=SUM(1,2)","+2026-01-01","@cmd"\n"Bob","2026-01-02","-1+1"',
    "sheet",
  );
  assert.equal(formulaCsv.messages[0].archived_origin.original_author, "'=SUM(1,2)");
  assert.equal(formulaCsv.messages[0].archived_origin.original_timestamp, "'+2026-01-01");
  assert.equal(formulaCsv.messages[0].body, "'@cmd");
  assert.equal(formulaCsv.messages[1].body, "'-1+1");
});

test("storeClient debounces, separates maxPerConv, requeues on error, and avoids delete resurrection", async () => {
  const calls: Array<{ cmd: string; args: any }> = [];
  currentInvoke = async (cmd, args) => {
    calls.push({ cmd, args });
    return undefined;
  };

  await storeClient.storeUpsertMessages([makeMsg("a", "c1", "m1")], 100);
  await storeClient.storeUpsertMessages([makeMsg("a", "c2", "m2")], 250);
  await storeClient.flushPendingUpserts();

  const upsertCalls = calls.filter((c) => c.cmd === "store_upsert_messages");
  assert.equal(upsertCalls.length, 2);
  assert.deepEqual(upsertCalls.map((c) => c.args.maxPerConv).sort((x, y) => x - y), [100, 250]);

  // Failure requeue preserves newer edits and skips deleted keys.
  const gate = deferred<void>();
  let failOnce = true;
  const seenAfter: CachedMessage[] = [];
  currentInvoke = async (cmd, args) => {
    if (cmd === "store_upsert_messages") {
      if (failOnce) {
        failOnce = false;
        await gate.promise;
        throw new Error("disk busy");
      }
      seenAfter.push(...args.messages);
    }
    return undefined;
  };

  await storeClient.storeUpsertMessages([makeMsg("a", "c1", "m-del", "old")], 100);
  await storeClient.storeUpsertMessages([makeMsg("a", "c1", "m-edit", "v1")], 100);
  const firstFlush = storeClient.flushPendingUpserts();
  const delPromise = storeClient.storeDeleteCachedMessage("a", "c1", "m-del");
  await storeClient.storeUpsertMessages([makeMsg("a", "c1", "m-edit", "v2")], 100);
  gate.resolve();
  await assert.rejects(() => firstFlush, /disk busy/);
  await delPromise;
  await storeClient.flushPendingUpserts();

  assert.equal(seenAfter.some((m) => m.message_id === "m-del"), false);
  const edited = seenAfter.find((m) => m.message_id === "m-edit");
  assert.ok(edited && edited.search_text === "v2");

  // Search forwards optional scope parameters.
  let capturedSearchArgs: any = null;
  currentInvoke = async (cmd, args) => {
    if (cmd === "store_search_messages") capturedSearchArgs = args;
    return [];
  };
  await storeClient.storeSearchMessages("needle", 25, { accountKey: "a", channelId: "c1", maxScan: 500 });
  assert.equal(capturedSearchArgs.accountKey, "a");
  assert.equal(capturedSearchArgs.channelId, "c1");
  assert.equal(capturedSearchArgs.maxScan, 500);
});

test("fileTransfer streaming uses resolvedAttachmentId for preview and rejects non-2xx", async () => {
  const origBmp = (globalThis as any).createImageBitmap;
  const origDoc = (globalThis as any).document;
  (globalThis as any).createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  (globalThis as any).document = {
    createElement(tag: string) {
      if (tag === "canvas") {
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage() {} }),
          toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([TINY_PNG], { type: "image/png" })),
        };
      }
      return { click() {}, href: "", download: "" };
    },
  };

  try {
    const uploadUrls: string[] = [];
    const keyBytes = new Uint8Array(32).fill(7);
    currentInvoke = async (cmd, _args, options) => {
      if (cmd === "net_encrypt_and_upload_attachment") {
        uploadUrls.push(options?.headers?.["x-cf-url"] ?? "");
        return {
          status: 201,
          server_body: JSON.stringify({ attachment_id: "srv-resolved-99" }),
          attachment_id: "client-temp",
          file_key_b64: b64Encode(keyBytes),
          nonce_b64: b64Encode(new Uint8Array(12).fill(1)),
          sha384_hex: "aa",
          pad_v: 1,
        };
      }
      return undefined;
    };

    const cache = new AttachmentCache();
    const fakeAcc = {
      payload: { max_upload_bytes: 1024 * 1024 },
      client: { baseUrl: "https://chat.example", getAccessToken: () => "tok" },
    } as any;
    const file = new File([TINY_PNG], "pic.png", { type: "image/png" });
    const res = await cache.uploadEncryptedAttachment(fakeAcc, "ch-1", file);
    assert.equal(res.meta?.attachment_id, "srv-resolved-99");
    assert.equal(res.meta?.preview_attachment_id, "srv-resolved-99");
    assert.equal(uploadUrls.length, 2);
    assert.ok(uploadUrls[1].endsWith("/api/v1/attachments/srv-resolved-99/preview"));

    // Non-2xx upload must throw.
    currentInvoke = async () => ({
      status: 500,
      server_body: "err",
      attachment_id: "x",
      file_key_b64: b64Encode(new Uint8Array(32).fill(3)),
      nonce_b64: b64Encode(new Uint8Array(12)),
      sha384_hex: "bb",
      pad_v: 1,
    });
    await assert.rejects(() => cache.uploadEncryptedAttachment(fakeAcc, "ch-1", file), /HTTP 500/);

    // Verify preview download uses AttachmentMeta correctly.
    const meta: AttachmentMeta = {
      attachment_id: "srv-resolved-99",
      filename: "pic.png",
      mime_type: "image/png",
      size_bytes: TINY_PNG.byteLength,
      file_key_b64: b64Encode(keyBytes),
      nonce_b64: b64Encode(new Uint8Array(12).fill(1)),
      sha384_hex: "aa",
      preview_attachment_id: "srv-resolved-99",
      preview_nonce_b64: b64Encode(new Uint8Array(12).fill(2)),
      preview_sha384_hex: "cc",
      pad_v: 1,
      preview_pad_v: 1,
    };
    currentInvoke = async (cmd) => {
      if (cmd === "net_download_and_decrypt_attachment") {
        return TINY_PNG.slice().buffer;
      }
      return undefined;
    };
    const previewUrl = await cache.fetchPreview(fakeAcc, "ch-1", meta);
    assert.ok(previewUrl && previewUrl.startsWith("data:image/png;base64,"));
    assert.equal(b64Decode(meta.file_key_b64).byteLength, 32);
  } finally {
    (globalThis as any).createImageBitmap = origBmp;
    (globalThis as any).document = origDoc;
  }
});
