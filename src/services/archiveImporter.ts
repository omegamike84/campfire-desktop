/**
 * Client-side Discord JSON/CSV & Matrix export JSON parser, sanitizer,
 * and chunked E2EE `importMessagesBatch` uploader.
 */

import { sanitizeUntrustedText } from "../utils/chatFormat.ts";
import type { ArchivedOriginMeta } from "../types";
import type { CampfirePortableClient } from "@campfire/sdk/browser";

export const ARCHIVE_BATCH_SIZE = 50;
export const MAX_ARCHIVE_BODY_LEN = 4000;
export const MAX_ARCHIVE_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB cap
export const MAX_ARCHIVE_MESSAGES = 10_000; // 10k message cap

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export interface ParsedArchiveMessage {
  body: string;
  archived_origin: ArchivedOriginMeta;
}

export interface ArchiveParseResult {
  platform: "discord" | "matrix";
  channelName: string;
  messages: ParsedArchiveMessage[];
  skipped: number;
}

export interface ArchiveImportProgress {
  done: number;
  total: number;
  failed: number;
  lastError?: string;
}

function assertArchiveByteLimit(rawText: string): void {
  const byteLen = new TextEncoder().encode(rawText).byteLength;
  if (byteLen > MAX_ARCHIVE_FILE_BYTES) {
    throw new Error(`Archive file exceeds maximum allowed size (${MAX_ARCHIVE_FILE_BYTES / (1024 * 1024)} MiB).`);
  }
}

function parseSafeJsonObject(rawJson: string): Record<string, unknown> {
  assertArchiveByteLimit(rawJson);
  const parsed: unknown = JSON.parse(rawJson, (key, value) => {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error("Archive contains forbidden object key.");
    }
    return value;
  });
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Archive JSON root must be a plain object.");
  }
  const proto = Object.getPrototypeOf(parsed);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error("Archive JSON root must be a plain object.");
  }
  return parsed as Record<string, unknown>;
}

function cleanField(raw: unknown, maxLen: number, fallback = ""): string {
  if (typeof raw !== "string" && typeof raw !== "number") return fallback;
  const txt = sanitizeUntrustedText(String(raw)).trim();
  if (!txt) return fallback;
  return txt.slice(0, maxLen);
}

function neutralizeCsvFormula(value: string): string {
  return CSV_FORMULA_PREFIX_RE.test(value) ? `'${value}` : value;
}

function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"' && csvText[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
      if (rows.length > MAX_ARCHIVE_MESSAGES + 1) {
        throw new Error(`Archive exceeds maximum of ${MAX_ARCHIVE_MESSAGES.toLocaleString()} messages.`);
      }
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

export function parseDiscordJson(rawJson: string): ArchiveParseResult {
  const parsed = parseSafeJsonObject(rawJson) as {
    channel?: { name?: unknown };
    messages?: Array<{
      author?: { name?: unknown; nickname?: unknown };
      content?: unknown;
      timestamp?: unknown;
    }>;
  };
  const channelName = cleanField(parsed.channel?.name, 80, "discord-import");
  const rawMessages = Array.isArray(parsed.messages) ? parsed.messages : [];
  if (rawMessages.length > MAX_ARCHIVE_MESSAGES) {
    throw new Error(`Archive exceeds maximum of ${MAX_ARCHIVE_MESSAGES.toLocaleString()} messages.`);
  }
  const messages: ParsedArchiveMessage[] = [];
  let skipped = 0;

  for (const item of rawMessages) {
    if (!item || typeof item !== "object") {
      skipped += 1;
      continue;
    }
    const body = cleanField(item.content, MAX_ARCHIVE_BODY_LEN);
    if (!body) {
      skipped += 1;
      continue;
    }
    const author = cleanField(item.author?.nickname || item.author?.name, 64, "Unknown");
    const ts = cleanField(item.timestamp, 64, new Date(0).toISOString());
    messages.push({
      body,
      archived_origin: {
        platform: "discord",
        original_author: author,
        original_timestamp: ts,
        original_channel: channelName,
      },
    });
  }
  return { platform: "discord", channelName, messages, skipped };
}

export function parseDiscordCsv(rawCsv: string, channelName = "discord-import"): ArchiveParseResult {
  assertArchiveByteLimit(rawCsv);
  const rows = parseCsvRows(rawCsv);
  if (rows.length < 2) {
    return { platform: "discord", channelName: cleanField(channelName, 80, "discord-import"), messages: [], skipped: 0 };
  }
  const headers = rows[0].map((h) => cleanField(h, 32).toLowerCase());
  const idxAuthor = headers.findIndex((h) => h === "author" || h === "username");
  const idxDate = headers.findIndex((h) => h === "date" || h === "timestamp");
  const idxContent = headers.findIndex((h) => h === "content" || h === "message");
  if (idxContent === -1) {
    throw new Error("CSV missing required Content column");
  }

  const cleanChannel = cleanField(channelName, 80, "discord-import");
  const messages: ParsedArchiveMessage[] = [];
  let skipped = 0;

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    const rawBody = cleanField(row[idxContent], MAX_ARCHIVE_BODY_LEN);
    if (!rawBody) {
      skipped += 1;
      continue;
    }
    if (messages.length >= MAX_ARCHIVE_MESSAGES) {
      throw new Error(`Archive exceeds maximum of ${MAX_ARCHIVE_MESSAGES.toLocaleString()} messages.`);
    }
    const body = neutralizeCsvFormula(rawBody);
    const author = neutralizeCsvFormula(cleanField(idxAuthor >= 0 ? row[idxAuthor] : "Unknown", 64, "Unknown"));
    const ts = neutralizeCsvFormula(cleanField(idxDate >= 0 ? row[idxDate] : "", 64, new Date(0).toISOString()));
    messages.push({
      body,
      archived_origin: {
        platform: "discord",
        original_author: author,
        original_timestamp: ts,
        original_channel: cleanChannel,
      },
    });
  }
  return { platform: "discord", channelName: cleanChannel, messages, skipped };
}

export function parseMatrixJson(rawJson: string): ArchiveParseResult {
  const parsed = parseSafeJsonObject(rawJson) as {
    room_name?: unknown;
    room_id?: unknown;
    messages?: Array<{
      type?: unknown;
      sender?: unknown;
      origin_server_ts?: unknown;
      content?: { body?: unknown; msgtype?: unknown };
    }>;
    chunk?: Array<{
      type?: unknown;
      sender?: unknown;
      origin_server_ts?: unknown;
      content?: { body?: unknown; msgtype?: unknown };
    }>;
  };
  const channelName = cleanField(parsed.room_name || parsed.room_id, 80, "matrix-import");
  const rawEvents = Array.isArray(parsed.messages)
    ? parsed.messages
    : Array.isArray(parsed.chunk)
      ? parsed.chunk
      : [];
  if (rawEvents.length > MAX_ARCHIVE_MESSAGES) {
    throw new Error(`Archive exceeds maximum of ${MAX_ARCHIVE_MESSAGES.toLocaleString()} messages.`);
  }
  const messages: ParsedArchiveMessage[] = [];
  let skipped = 0;

  for (const ev of rawEvents) {
    if (!ev || typeof ev !== "object") {
      skipped += 1;
      continue;
    }
    if (typeof ev.type === "string" && ev.type !== "m.room.message") {
      skipped += 1;
      continue;
    }
    const body = cleanField(ev.content?.body, MAX_ARCHIVE_BODY_LEN);
    if (!body) {
      skipped += 1;
      continue;
    }
    const author = cleanField(ev.sender, 64, "@unknown");
    const ts =
      typeof ev.origin_server_ts === "number" && Number.isFinite(ev.origin_server_ts)
        ? new Date(ev.origin_server_ts).toISOString()
        : new Date(0).toISOString();
    messages.push({
      body,
      archived_origin: {
        platform: "matrix",
        original_author: author,
        original_timestamp: ts,
        original_channel: channelName,
      },
    });
  }
  return { platform: "matrix", channelName, messages, skipped };
}

export function parseArchiveFile(filename: string, rawText: string): ArchiveParseResult {
  assertArchiveByteLimit(rawText);
  const lower = filename.toLowerCase();
  if (lower.endsWith(".csv")) {
    return parseDiscordCsv(rawText, filename.replace(/\.csv$/i, ""));
  }
  const parsed = parseSafeJsonObject(rawText);
  if (Array.isArray(parsed.chunk) || typeof parsed.room_id === "string" || typeof parsed.room_name === "string") {
    return parseMatrixJson(rawText);
  }
  return parseDiscordJson(rawText);
}

export function chunkArchiveMessages<T>(items: T[], batchSize = ARCHIVE_BATCH_SIZE): T[][] {
  const size = Math.max(1, Math.min(100, Math.floor(batchSize)));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export async function uploadArchiveMessages(options: {
  client: CampfirePortableClient;
  channelId: string;
  epoch: number;
  messages: ParsedArchiveMessage[];
  batchSize?: number;
  signal?: AbortSignal;
  onProgress?: (p: ArchiveImportProgress) => void;
}): Promise<ArchiveImportProgress> {
  const chunks = chunkArchiveMessages(options.messages, options.batchSize ?? ARCHIVE_BATCH_SIZE);
  let done = 0;
  let failed = 0;
  let lastError: string | undefined;
  const total = options.messages.length;

  for (const chunk of chunks) {
    if (options.signal?.aborted) break;
    try {
      await options.client.importMessagesBatch(options.channelId, {
        epoch: options.epoch,
        items: chunk.map((m) => ({
          body: m.body,
          archived_origin: {
            source: m.archived_origin.platform,
            original_author: m.archived_origin.original_author,
            original_timestamp: m.archived_origin.original_timestamp,
          },
        })),
      });
      done += chunk.length;
    } catch (err) {
      failed += chunk.length;
      lastError = err instanceof Error ? err.message : String(err);
    }
    options.onProgress?.({ done, total, failed, lastError });
  }
  return { done, total, failed, lastError };
}
