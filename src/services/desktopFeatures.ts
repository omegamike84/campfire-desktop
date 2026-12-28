/**
 * Higher-level Campfire Desktop collaboration helpers built on CampfirePortableClient:
 * - Polls (create, vote, close)
 * - Reactions (add, remove)
 * - Channel Traces (list, create note/image/audio, delete)
 * - Hearth Sparks & Campfire Lit status
 * - Slash Commands lookup
 */

import {
  b64Decode,
  b64Encode,
  randomUuid,
  utf8Decode,
  utf8Encode,
  type HearthStatus,
} from "@campfire/sdk/browser";
import type { AccountRuntimeState } from "./accountManager";
import { isAllowedImageMagic, isSafeImageHeader, stripMainImageExif } from "./fileTransfer";
import type { ChannelTraceView, PollView, SlashCommandItem } from "../types";

export async function fetchChannelCommands(
  acc: AccountRuntimeState,
  channelId: string,
): Promise<SlashCommandItem[]> {
  try {
    const raw = await acc.client.listChannelCommands(channelId);
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { commands?: unknown[] })?.commands)
        ? ((raw as { commands: unknown[] }).commands)
        : [];
    const out: SlashCommandItem[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const name = String(obj.name ?? obj.command ?? "").replace(/^\/+/, "").trim();
      if (!name) continue;
      out.push({
        name,
        description: String(obj.description ?? ""),
        usage: obj.usage ? String(obj.usage) : undefined,
        botName: obj.bot_name ? String(obj.bot_name) : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchHearthStatus(acc: AccountRuntimeState): Promise<HearthStatus | null> {
  try {
    return await acc.client.getHearthStatus();
  } catch {
    return null;
  }
}

export async function toggleHearthSpark(
  acc: AccountRuntimeState,
  channelId: string,
  active: boolean,
  ttlMinutes = 20,
): Promise<boolean> {
  if (active) {
    await acc.client.extinguishSpark();
    return false;
  }
  await acc.client.lightSpark(channelId, { ttlMinutes });
  return true;
}

export async function createEncryptedPoll(
  acc: AccountRuntimeState,
  channelId: string,
  question: string,
  optionLabels: string[],
  allowsMultiSelect = false,
): Promise<PollView> {
  const latest = acc.client.getLatestChannelCek(channelId);
  if (!latest) throw new Error("Missing channel encryption key");
  if (!acc.client.sigKeypair || !acc.client.deviceId || !acc.client.userId) {
    throw new Error("Account identity keys unavailable");
  }
  const pollId = randomUuid();
  const messageId = randomUuid();

  const qEnc = await acc.client.crypto.encryptMessage({
    cek: latest.cek,
    channelId,
    objUuid: pollId,
    authorId: acc.client.userId,
    epoch: latest.epoch,
    plaintext: utf8Encode(question.trim()),
  });
  const qSig = await acc.client.crypto.signMessage(
    acc.client.sigKeypair.privateKey,
    qEnc.aad,
    qEnc.nonce,
    qEnc.ciphertext,
  );

  const optionsPayload = [];
  const optionsView = [];
  for (let i = 0; i < optionLabels.length; i += 1) {
    const label = optionLabels[i].trim();
    if (!label) continue;
    const optId = randomUuid();
    const oEnc = await acc.client.crypto.encryptMessage({
      cek: latest.cek,
      channelId,
      objUuid: optId,
      authorId: acc.client.userId,
      epoch: latest.epoch,
      plaintext: utf8Encode(label),
    });
    optionsPayload.push({
      id: optId,
      position: i,
      label_ciphertext: b64Encode(oEnc.ciphertext),
      label_nonce: b64Encode(oEnc.nonce),
    });
    optionsView.push({
      id: optId,
      position: i,
      label,
      votes: 0,
      votedByMe: false,
    });
  }
  if (optionsPayload.length < 2) {
    throw new Error("A poll requires at least 2 options");
  }

  await acc.client.createPoll(channelId, {
    id: pollId,
    message_id: messageId,
    sender_device_id: acc.client.deviceId,
    epoch: latest.epoch,
    question_ciphertext: b64Encode(qEnc.ciphertext),
    question_nonce: b64Encode(qEnc.nonce),
    sender_sig: b64Encode(qSig),
    allows_multi_select: allowsMultiSelect,
    options: optionsPayload,
  });

  return {
    id: pollId,
    message_id: messageId,
    question: question.trim(),
    options: optionsView,
    closed: false,
    allows_multi_select: allowsMultiSelect,
    totalVotes: 0,
  };
}

export async function addEncryptedReaction(
  acc: AccountRuntimeState,
  channelId: string,
  messageId: string,
  emoji: string,
): Promise<string> {
  const latest = acc.client.getLatestChannelCek(channelId);
  if (!latest || !acc.client.userId) {
    throw new Error("Missing channel encryption key");
  }
  const slotId = randomUuid();
  const enc = await acc.client.crypto.encryptMessage({
    cek: latest.cek,
    channelId,
    objUuid: slotId,
    authorId: acc.client.userId,
    epoch: latest.epoch,
    plaintext: utf8Encode(emoji),
  });
  await acc.client.addReaction(channelId, messageId, {
    reaction_slot_id: slotId,
    ciphertext_emoji: b64Encode(enc.ciphertext),
    nonce: b64Encode(enc.nonce),
    epoch: latest.epoch,
  });
  return slotId;
}

const ALLOWED_AUDIO_MIME_RE = /^audio\/(webm|ogg|mp4|mpeg|wav)(;.*)?$/i;

export async function fetchDecryptedTraces(
  acc: AccountRuntimeState,
  channelId: string,
): Promise<ChannelTraceView[]> {
  try {
    const [resp, channelKeys] = await Promise.all([
      acc.client.listChannelTraces(channelId),
      acc.client.getChannelKeys(channelId, true).catch(() => []),
    ]);
    const keyByDev = new Map(channelKeys.map((k) => [k.device_id.toLowerCase(), k.ik_sig_pub]));
    const items = Array.isArray(resp.traces) ? resp.traces : [];
    const out: ChannelTraceView[] = [];
    for (const tr of items) {
      let text = "";
      let mimeType: string | undefined;
      let blobNonceB64: string | undefined;
      let blobUrl: string | null = null;
      let verified = false;

      const cek =
        acc.client.getChannelCek(channelId, tr.epoch) ??
        acc.client.getLatestChannelCek(channelId)?.cek;
      if (cek && tr.meta_nonce && tr.meta_ciphertext) {
        const metaNonce = b64Decode(tr.meta_nonce);
        const metaCt = b64Decode(tr.meta_ciphertext);
        const senderPub = tr.sender_device_id
          ? keyByDev.get(tr.sender_device_id.toLowerCase())
          : undefined;
        const normChan = channelId.toLowerCase();
        const normTraceId = tr.trace_id.toLowerCase();
        const normAuthorId = tr.author_id.toLowerCase();
        if (senderPub && tr.sender_sig) {
          try {
            const aad = utf8Encode(`campfire-msg-aad-v1|${normChan}|${normTraceId}|${normAuthorId}|${tr.epoch}|`);
            verified = await acc.client.crypto.verifyMessageSignature(
              senderPub,
              aad,
              metaNonce,
              metaCt,
              b64Decode(tr.sender_sig),
            );
          } catch {
            verified = false;
          }
        }
        // Strict verify-before-decrypt: refuse to AEAD-decrypt metadata or blob if signature is invalid.
        if (!verified) {
          text = "[Unverified trace — blocked]";
        } else {
          try {
            const pt = await acc.client.crypto.decryptMessage({
              cek,
              channelId: normChan,
              objUuid: normTraceId,
              authorId: normAuthorId,
              epoch: tr.epoch,
              nonce: metaNonce,
              ciphertext: metaCt,
            });
            const raw = utf8Decode(pt);
            let blobKeyB64: string | undefined;
            let blobSha384Hex: string | undefined;
            let blobPadV: number | undefined;
            try {
              const parsed = JSON.parse(raw) as {
                text?: string;
                caption?: string;
                mime_type?: string;
                blob_nonce_b64?: string;
                blob_key_b64?: string;
                blob_sha384_hex?: string;
                blob_pad_v?: number;
              };
              text = String(parsed.text ?? parsed.caption ?? raw);
              mimeType = parsed.mime_type;
              blobNonceB64 = parsed.blob_nonce_b64;
              blobKeyB64 = parsed.blob_key_b64;
              blobSha384Hex = parsed.blob_sha384_hex;
              blobPadV = parsed.blob_pad_v;
            } catch {
              text = raw;
            }
            if (tr.blob_uploaded && blobNonceB64 && (tr.trace_kind === "pin_image" || tr.trace_kind === "audio_postcard")) {
              try {
                const ctBlob = await acc.client.downloadTraceBlob(channelId, tr.trace_id);
                let ptBlob: Uint8Array;
                if (blobKeyB64) {
                  const fileKey = b64Decode(blobKeyB64);
                  try {
                    ptBlob = await acc.client.crypto.decryptAttachmentBlob({
                      ciphertext: ctBlob,
                      channelId: normChan,
                      attachmentId: normTraceId,
                      fileKey,
                      nonce: b64Decode(blobNonceB64),
                      isPreview: false,
                      expectedSha384Hex: blobSha384Hex,
                      padV: blobPadV ?? 0,
                    });
                  } finally {
                    fileKey.fill(0);
                  }
                } else {
                  ptBlob = await acc.client.crypto.decryptMessage({
                    cek,
                    channelId: normChan,
                    objUuid: `${normTraceId}:blob`,
                    authorId: normAuthorId,
                    epoch: tr.epoch,
                    nonce: b64Decode(blobNonceB64),
                    ciphertext: ctBlob,
                  });
                }
                if (tr.trace_kind === "pin_image") {
                  const imgMime = isAllowedImageMagic(ptBlob);
                  if (imgMime && isSafeImageHeader(ptBlob)) {
                    blobUrl = `data:${imgMime};base64,${b64Encode(ptBlob)}`;
                    mimeType = imgMime;
                  }
                } else if (tr.trace_kind === "audio_postcard") {
                  const safeAudioMime =
                    mimeType && ALLOWED_AUDIO_MIME_RE.test(mimeType)
                      ? mimeType.split(";")[0]
                      : "audio/webm";
                  blobUrl = `data:${safeAudioMime};base64,${b64Encode(ptBlob)}`;
                  mimeType = safeAudioMime;
                }
              } catch {
                blobUrl = null;
              }
            }
          } catch {
            text = "[Encrypted trace]";
          }
        }
      }
      out.push({
        id: tr.trace_id,
        channel_id: channelId,
        surface_id: tr.surface_id,
        trace_kind: tr.trace_kind,
        author_name:
          acc.friends.find((f) => f.peer_user_id === tr.author_id)?.display_name ||
          (tr.author_id === acc.payload.user_id ? acc.payload.display_name : tr.author_id.slice(0, 8)),
        text,
        mime_type: mimeType,
        blob_url: blobUrl,
        verified,
        created_at: tr.created_at,
        expires_at: tr.expires_at ?? null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function postNoteTrace(
  acc: AccountRuntimeState,
  channelId: string,
  text: string,
  ttlHours = 24,
): Promise<void> {
  const latest = acc.client.getLatestChannelCek(channelId);
  if (!latest || !acc.client.sigKeypair || !acc.client.userId) {
    throw new Error("Channel key or identity unavailable");
  }
  const traceId = randomUuid().toLowerCase();
  const normChan = channelId.toLowerCase();
  const normAuthorId = acc.client.userId.toLowerCase();
  const enc = await acc.client.crypto.encryptMessage({
    cek: latest.cek,
    channelId: normChan,
    objUuid: traceId,
    authorId: normAuthorId,
    epoch: latest.epoch,
    plaintext: utf8Encode(JSON.stringify({ text: text.trim() })),
  });
  const sig = await acc.client.crypto.signMessage(
    acc.client.sigKeypair.privateKey,
    enc.aad,
    enc.nonce,
    enc.ciphertext,
  );
  await acc.client.createChannelTrace(channelId, {
    traceId,
    surfaceId: "board",
    traceKind: "pin_note",
    epoch: latest.epoch,
    metaNonce: b64Encode(enc.nonce),
    metaCiphertext: b64Encode(enc.ciphertext),
    senderSig: b64Encode(sig),
    expectedBlobBytes: 0,
    ttlHours,
  });
}

export async function postBlobTrace(
  acc: AccountRuntimeState,
  channelId: string,
  kind: "image" | "audio",
  caption: string,
  bytes: Uint8Array,
  mimeType: string,
  ttlHours = 24,
): Promise<void> {
  const latest = acc.client.getLatestChannelCek(channelId);
  if (!latest || !acc.client.sigKeypair || !acc.client.userId) {
    throw new Error("Channel key or identity unavailable");
  }
  const maxBytes = acc.payload.max_upload_bytes ?? 25 * 1024 * 1024;
  if (bytes.byteLength > maxBytes) {
    throw new Error(`Trace media exceeds maximum upload size (${Math.round(maxBytes / (1024 * 1024))} MiB).`);
  }
  let safeBytes = bytes;
  let safeMime = mimeType;
  if (kind === "image") {
    const detected = isAllowedImageMagic(bytes);
    if (!detected) {
      throw new Error("Unsupported image format. Only PNG, JPEG, and WebP are allowed.");
    }
    if (!isSafeImageHeader(bytes)) {
      throw new Error("Image dimensions exceed safety limits or header is invalid.");
    }
    safeBytes = await stripMainImageExif(null, bytes);
    safeMime = detected;
  } else if (!ALLOWED_AUDIO_MIME_RE.test(mimeType)) {
    safeMime = "audio/webm";
  }

  const traceId = randomUuid().toLowerCase();
  const normChan = channelId.toLowerCase();
  const normAuthorId = acc.client.userId.toLowerCase();
  const blobEnc = await acc.client.crypto.encryptAttachmentBlob({
    plaintext: safeBytes,
    channelId: normChan,
    attachmentId: traceId,
    isPreview: false,
    pad: true,
  });
  let metaEnc;
  let sig;
  try {
    metaEnc = await acc.client.crypto.encryptMessage({
      cek: latest.cek,
      channelId: normChan,
      objUuid: traceId,
      authorId: normAuthorId,
      epoch: latest.epoch,
      plaintext: utf8Encode(
        JSON.stringify({
          text: caption.trim(),
          mime_type: safeMime,
          blob_key_b64: b64Encode(blobEnc.fileKey),
          blob_nonce_b64: b64Encode(blobEnc.nonce),
          blob_sha384_hex: blobEnc.sha384Hex,
          blob_pad_v: blobEnc.padV ?? 1,
        }),
      ),
    });
    sig = await acc.client.crypto.signMessage(
      acc.client.sigKeypair.privateKey,
      metaEnc.aad,
      metaEnc.nonce,
      metaEnc.ciphertext,
    );
  } finally {
    blobEnc.fileKey.fill(0);
  }
  await acc.client.createChannelTrace(channelId, {
    traceId,
    surfaceId: kind === "audio" ? "postcard" : "pinboard",
    traceKind: kind === "audio" ? "audio_postcard" : "pin_image",
    epoch: latest.epoch,
    metaNonce: b64Encode(metaEnc.nonce),
    metaCiphertext: b64Encode(metaEnc.ciphertext),
    senderSig: b64Encode(sig),
    expectedBlobBytes: blobEnc.ciphertext.byteLength,
    ttlHours,
  });
  await acc.client.uploadTraceBlob(channelId, traceId, blobEnc.ciphertext);
}
