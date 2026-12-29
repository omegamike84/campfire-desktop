import {
  b64Decode,
  b64Encode,
  hexEncode,
  randomUuid,
  selectSafeIceConfig,
  utf8Decode,
} from "@campfire/sdk/browser";
import {
  hashApprovedFileSha384,
  p2pRecvAbort,
  p2pRecvFinalizeToSave,
  p2pRecvOpen,
  p2pRecvWriteChunk,
  readApprovedFileChunk,
  releaseApprovedFileToken,
} from "../sdk/tauriAdapters.ts";
import { sanitizeDownloadFilename } from "../utils/filename.ts";
import type { AccountRuntimeState } from "./accountManager";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Compute streaming SHA-384 over a `File`/`Blob` using lazy 64 KiB `file.slice()` reads.
 * Uses pure-WebCrypto streaming-safe chunk hashing when available without loading 256 MiB at once.
 */
async function hashFileSha384Sliced(
  acc: AccountRuntimeState,
  file: File,
): Promise<string> {
  // Small files (< 4 MiB) use single slice directly through the crypto provider.
  if (file.size <= 4 * 1024 * 1024) {
    const buf = new Uint8Array(await file.arrayBuffer());
    return hexEncode(await acc.client.crypto.sha384(buf));
  }
  return hashBlobSha384Streaming(file);
}

/**
 * Pure-JS FIPS 180-4 streaming SHA-384 using lazy 64 KiB `Blob.slice()` reads so
 * peak JS heap stays ~64 KiB even on 256 MiB P2P transfers.
 */
export async function hashBlobSha384Streaming(file: Blob): Promise<string> {
  const K = SHA384_K;
  let h0 = 0xcbbb9d5dc1059ed8n, h1 = 0x629a292a367cd507n, h2 = 0x9159015a3070dd17n, h3 = 0x152fecd8f70e5939n;
  let h4 = 0x67332667ffc00b31n, h5 = 0x8eb44a8768581511n, h6 = 0xdb0c2e0d64f98fa7n, h7 = 0x47b5481dbefa4fa4n;
  const MASK = 0xffffffffffffffffn;
  const rotr = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & MASK;
  const w = new Array<bigint>(80).fill(0n);

  const compress = (block: Uint8Array) => {
    const dv = new DataView(block.buffer, block.byteOffset, block.byteLength);
    for (let i = 0; i < 16; i += 1) w[i] = dv.getBigUint64(i * 8, false);
    for (let i = 16; i < 80; i += 1) {
      const s0 = rotr(w[i - 15], 1n) ^ rotr(w[i - 15], 8n) ^ (w[i - 15] >> 7n);
      const s1 = rotr(w[i - 2], 19n) ^ rotr(w[i - 2], 61n) ^ (w[i - 2] >> 6n);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) & MASK;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 80; i += 1) {
      const S1 = rotr(e, 14n) ^ rotr(e, 18n) ^ rotr(e, 41n);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) & MASK;
      const S0 = rotr(a, 28n) ^ rotr(a, 34n) ^ rotr(a, 39n);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) & MASK;
      h = g; g = f; f = e; e = (d + temp1) & MASK;
      d = c; c = b; b = a; a = (temp1 + temp2) & MASK;
    }
    h0 = (h0 + a) & MASK; h1 = (h1 + b) & MASK; h2 = (h2 + c) & MASK; h3 = (h3 + d) & MASK;
    h4 = (h4 + e) & MASK; h5 = (h5 + f) & MASK; h6 = (h6 + g) & MASK; h7 = (h7 + h) & MASK;
  };

  let carry = new Uint8Array(0);
  let totalBytes = 0;
  for (let off = 0; off < file.size; off += 64 * 1024) {
    const part = new Uint8Array(await file.slice(off, Math.min(file.size, off + 64 * 1024)).arrayBuffer());
    totalBytes += part.byteLength;
    const buf = carry.byteLength > 0 ? new Uint8Array(carry.byteLength + part.byteLength) : part;
    if (carry.byteLength > 0) {
      buf.set(carry, 0);
      buf.set(part, carry.byteLength);
    }
    let pos = 0;
    while (pos + 128 <= buf.byteLength) {
      compress(buf.subarray(pos, pos + 128));
      pos += 128;
    }
    carry = buf.subarray(pos).slice();
  }
  const padLen = ((112 - ((carry.byteLength + 1) % 128)) + 128) % 128;
  const finalBuf = new Uint8Array(carry.byteLength + 1 + padLen + 16);
  finalBuf.set(carry, 0);
  finalBuf[carry.byteLength] = 0x80;
  const fdv = new DataView(finalBuf.buffer);
  const bitLen = BigInt(totalBytes) * 8n;
  fdv.setBigUint64(finalBuf.byteLength - 16, bitLen >> 64n, false);
  fdv.setBigUint64(finalBuf.byteLength - 8, bitLen & MASK, false);
  for (let pos = 0; pos < finalBuf.byteLength; pos += 128) {
    compress(finalBuf.subarray(pos, pos + 128));
  }
  return [h0, h1, h2, h3, h4, h5].map((x) => x.toString(16).padStart(16, "0")).join("");
}

const SHA384_K: bigint[] = [
  0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
  0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
  0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
  0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
  0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
  0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
  0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
  0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
  0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
  0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
  0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
  0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
  0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
  0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
  0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
  0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
  0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
  0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
  0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
  0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n,
];

const P2P_CHUNK_SIZE = 64 * 1024; // 64 KiB CFP2 chunks
export const MAX_P2P_FILE_BYTES = 256 * 1024 * 1024; // 256 MiB receiver safety cap
export const MAX_PENDING_OFFERS = 16;
const DC_HIGH_WATER_MARK = 1024 * 1024; // 1 MiB backpressure high-water mark
const DC_LOW_WATER_MARK = 256 * 1024; // 256 KiB resume threshold
const SHA384_HEX_RE = /^[0-9a-f]{96}$/i;

export interface TransferProgress {
  transferId: string;
  filename: string;
  direction: "send" | "receive";
  bytesDone: number;
  bytesTotal: number;
  status: "negotiating" | "transferring" | "done" | "error" | "cancelled";
  error?: string;
}

export interface IncomingP2pOffer {
  transferId: string;
  accountKey: string;
  dmId: string;
  senderUserId: string;
  senderName: string;
  epoch: number;
  filename: string;
  sizeBytes: number;
  sha384: string;
  fileKeyB64: string;
  sdp: string;
}

/**
 * Serializes async work items strictly in FIFO order so bursty DataChannel
 * deliveries never race chunk index checks or buffer writes.
 */
export function createSequentialQueue(): {
  enqueue(task: () => Promise<void>): Promise<void>;
} {
  let tail: Promise<void> = Promise.resolve();
  return {
    enqueue(task: () => Promise<void>): Promise<void> {
      const next = tail.then(task, task);
      tail = next.catch(() => {});
      return next;
    },
  };
}

export function validateIncomingChunkSize(
  receivedBytes: number,
  chunkByteLength: number,
  declaredSizeBytes: number,
  maxBytes = MAX_P2P_FILE_BYTES,
): void {
  const nextTotal = receivedBytes + chunkByteLength;
  if (nextTotal > maxBytes) {
    throw new Error(`P2P transfer exceeded maximum allowed size (${maxBytes} bytes)`);
  }
  if (declaredSizeBytes > 0 && nextTotal > declaredSizeBytes) {
    throw new Error(
      `P2P transfer exceeded declared size (${nextTotal} > ${declaredSizeBytes} bytes)`,
    );
  }
}

interface PendingOfferEntry {
  acc: AccountRuntimeState;
  offer: IncomingP2pOffer;
  bufferedIce: RTCIceCandidateInit[];
}

interface ActiveTransfer {
  pc: RTCPeerConnection;
  acc: AccountRuntimeState;
  dmId: string;
  peerUserId: string;
  epoch: number;
  fileKey: Uint8Array;
  cancelled: boolean;
  diskStreaming: boolean;
  chunks: Uint8Array[];
  expectedIndex: number;
  expectedSha384: string;
  filename: string;
  sizeBytes: number;
  receivedBytes: number;
  queue: ReturnType<typeof createSequentialQueue>;
}

function waitForBufferDrain(
  dc: RTCDataChannel,
  thresholdBytes: number,
  isCancelled: () => boolean,
  timeoutMs = 10_000,
): Promise<void> {
  if (dc.bufferedAmount <= thresholdBytes || dc.readyState !== "open" || isCancelled()) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      dc.removeEventListener("bufferedamountlow", onLow);
      dc.removeEventListener("close", finish);
      resolve();
    };
    const onLow = () => {
      if (dc.bufferedAmount <= thresholdBytes || isCancelled()) {
        finish();
      }
    };
    const timer = window.setTimeout(finish, timeoutMs);
    dc.addEventListener("bufferedamountlow", onLow);
    dc.addEventListener("close", finish);
  });
}

export class P2pTransferManager {
  private transfers = new Map<string, ActiveTransfer>();
  private pendingOffers = new Map<string, PendingOfferEntry>();
  private progressList = new Map<string, TransferProgress>();
  private listeners = new Set<(list: TransferProgress[]) => void>();
  private offerListeners = new Set<(offer: IncomingP2pOffer) => void>();

  onChange(fn: (list: TransferProgress[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onIncomingOffer(fn: (offer: IncomingP2pOffer) => void): () => void {
    this.offerListeners.add(fn);
    return () => this.offerListeners.delete(fn);
  }

  private emit(p: TransferProgress): void {
    this.progressList.set(p.transferId, p);
    for (const fn of this.listeners) fn([...this.progressList.values()]);
  }

  cancel(transferId: string): void {
    const pending = this.pendingOffers.get(transferId);
    if (pending) {
      this.pendingOffers.delete(transferId);
      void pending.acc.client
        .sendP2pSignalEncrypted({
          dmId: pending.offer.dmId,
          targetUserId: pending.offer.senderUserId,
          transferId,
          signalType: "cancel",
          epoch: pending.offer.epoch,
          payload: {},
        })
        .catch(() => {});
    }
    const t = this.transfers.get(transferId);
    if (!t) return;
    t.cancelled = true;
    t.chunks = [];
    if (t.diskStreaming) void p2pRecvAbort(transferId);
    t.pc.close();
    t.fileKey.fill(0);
    this.transfers.delete(transferId);
    void t.acc.client
      .sendP2pSignalEncrypted({
        dmId: t.dmId,
        targetUserId: t.peerUserId,
        transferId,
        signalType: "cancel",
        epoch: t.epoch,
        payload: {},
      })
      .catch(() => {});
    const prev = this.progressList.get(transferId);
    if (prev) this.emit({ ...prev, status: "cancelled" });
  }

  async sendFileDirect(
    acc: AccountRuntimeState,
    dmId: string,
    targetUserId: string,
    epoch: number,
    file: File,
  ): Promise<void> {
    if (file.size > MAX_P2P_FILE_BYTES) {
      throw new Error(`File exceeds ${MAX_P2P_FILE_BYTES / (1024 * 1024)} MiB P2P limit.`);
    }
    const safeName = sanitizeDownloadFilename(file.name);
    const transferId = randomUuid();
    const fileKey = await acc.client.crypto.randomBytes(32);
    const sha384 = await hashFileSha384Sliced(acc, file);

    const iceServers = await acc.client.getIceServers().catch(() => []);
    const dmMeta = acc.dms.find((d) => d.dm_id === dmId || d.channel_id === dmId);
    const iceSel = selectSafeIceConfig(iceServers as any[], dmMeta);
    if (iceSel.mode === "blocked_no_turn" || !iceSel.rtcConfig) {
      fileKey.fill(0);
      throw new Error(
        "Direct P2P file transfer is blocked on non-peered DMs without a TURN relay to protect your IP. Choose a file under the server upload limit to send encrypted, or ask your server admin to enable a TURN relay.",
      );
    }
    const pc = new RTCPeerConnection(iceSel.rtcConfig as RTCConfiguration);
    let tx: ActiveTransfer | undefined;
    try {
      const dc = pc.createDataChannel("campfire-p2p-file-v1", { ordered: true });
      dc.binaryType = "arraybuffer";
      dc.bufferedAmountLowThreshold = DC_LOW_WATER_MARK;

      tx = {
        pc,
        acc,
        dmId,
        peerUserId: targetUserId,
        epoch,
        fileKey,
        cancelled: false,
        diskStreaming: false,
        chunks: [],
        expectedIndex: 0,
        expectedSha384: sha384,
        filename: safeName,
        sizeBytes: file.size,
        receivedBytes: 0,
        queue: createSequentialQueue(),
      };
      this.transfers.set(transferId, tx);
      this.emit({
        transferId,
        filename: safeName,
        direction: "send",
        bytesDone: 0,
        bytesTotal: file.size,
        status: "negotiating",
      });

      pc.onicecandidate = (ev) => {
        if (!ev.candidate || !tx || tx.cancelled) return;
        if (iceSel.mode === "relay_only") {
          const c = String(ev.candidate.candidate || "").toLowerCase();
          if (!c.includes(" typ relay")) return;
        }
        void acc.client
          .sendP2pSignalEncrypted({
            dmId,
            targetUserId,
            transferId,
            signalType: "ice_candidate",
            epoch,
            payload: { candidate: ev.candidate },
          })
          .catch(() => {});
      };

      dc.onopen = () => {
        void (async () => {
          try {
            const totalSize = file.size;
            let offset = 0;
            let idx = 0;
            while (offset < totalSize || (totalSize === 0 && idx === 0)) {
              if (!tx || tx.cancelled) return;
              if (dc.bufferedAmount > DC_HIGH_WATER_MARK) {
                await waitForBufferDrain(dc, DC_LOW_WATER_MARK, () => Boolean(!tx || tx.cancelled));
                if (!tx || tx.cancelled) return;
              }
              const end = Math.min(totalSize, offset + P2P_CHUNK_SIZE);
              const slice =
                totalSize === 0
                  ? new Uint8Array(0)
                  : new Uint8Array(await file.slice(offset, end).arrayBuffer());
              const isFinal = end >= totalSize;
              const frame = await acc.client.crypto.encodeP2pChunk({
                transferId,
                fileKey,
                chunkIndex: idx,
                plaintext: slice,
                isFinal,
              });
              const frameBuf = new ArrayBuffer(frame.byteLength);
              new Uint8Array(frameBuf).set(frame);
              dc.send(frameBuf);
              offset = end;
              idx += 1;
              this.emit({
                transferId,
                filename: safeName,
                direction: "send",
                bytesDone: offset,
                bytesTotal: totalSize,
                status: isFinal ? "done" : "transferring",
              });
              if (isFinal) break;
            }
            await waitForBufferDrain(dc, 0, () => Boolean(!tx || tx.cancelled), 10_000);
          } catch (err) {
            this.emit({
              transferId,
              filename: safeName,
              direction: "send",
              bytesDone: 0,
              bytesTotal: file.size,
              status: "error",
              error: String(err),
            });
          } finally {
            fileKey.fill(0);
            pc.close();
            this.transfers.delete(transferId);
          }
        })();
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await acc.client.sendP2pSignalEncrypted({
        dmId,
        targetUserId,
        transferId,
        signalType: "offer",
        epoch,
        payload: {
          transfer_id: transferId,
          filename: safeName,
          size_bytes: file.size,
          sha384,
          file_key_b64: b64Encode(fileKey),
          mime: file.type || "application/octet-stream",
          chunk_size: P2P_CHUNK_SIZE,
          sdp: offer.sdp,
        },
      });
    } catch (err) {
      if (tx) tx.cancelled = true;
      fileKey.fill(0);
      pc.close();
      this.transfers.delete(transferId);
      throw err;
    }
  }

  /**
   * Stream a 256 MiB+ direct P2P file from a Rust-approved file token without
   * buffering the full file in WebView RAM. Releases the token when finished/aborted.
   */
  async sendFileDirectFromToken(
    acc: AccountRuntimeState,
    dmId: string,
    targetUserId: string,
    epoch: number,
    dto: { token: string; filename: string; size_bytes: number; mime_guess?: string },
  ): Promise<void> {
    if (dto.size_bytes > MAX_P2P_FILE_BYTES) {
      await releaseApprovedFileToken(dto.token);
      throw new Error(`File exceeds ${MAX_P2P_FILE_BYTES / (1024 * 1024)} MiB P2P limit.`);
    }
    const safeName = sanitizeDownloadFilename(dto.filename);
    const transferId = randomUuid();
    const fileKey = await acc.client.crypto.randomBytes(32);
    let handedToDc = false;
    let pc: RTCPeerConnection | null = null;
    let tx: ActiveTransfer | undefined;
    try {
      const sha384 = await hashApprovedFileSha384(dto.token);
      const iceServers = await acc.client.getIceServers().catch(() => []);
      const dmMeta = acc.dms.find((d) => d.dm_id === dmId || d.channel_id === dmId);
      const iceSel = selectSafeIceConfig(iceServers as any[], dmMeta);
      if (iceSel.mode === "blocked_no_turn" || !iceSel.rtcConfig) {
        throw new Error(
          "Direct P2P file transfer is blocked on non-peered DMs without a TURN relay to protect your IP.",
        );
      }
      pc = new RTCPeerConnection(iceSel.rtcConfig as RTCConfiguration);
      const dc = pc.createDataChannel("campfire-p2p-file-v1", { ordered: true });
      dc.binaryType = "arraybuffer";
      dc.bufferedAmountLowThreshold = DC_LOW_WATER_MARK;

      tx = {
        pc,
        acc,
        dmId,
        peerUserId: targetUserId,
        epoch,
        fileKey,
        cancelled: false,
        diskStreaming: true,
        chunks: [],
        expectedIndex: 0,
        expectedSha384: sha384,
        filename: safeName,
        sizeBytes: dto.size_bytes,
        receivedBytes: 0,
        queue: createSequentialQueue(),
      };
      this.transfers.set(transferId, tx);
      this.emit({
        transferId,
        filename: safeName,
        direction: "send",
        bytesDone: 0,
        bytesTotal: dto.size_bytes,
        status: "negotiating",
      });

      pc.onicecandidate = (ev) => {
        if (!ev.candidate || !tx || tx.cancelled) return;
        if (iceSel.mode === "relay_only") {
          const c = String(ev.candidate.candidate || "").toLowerCase();
          if (!c.includes(" typ relay")) return;
        }
        void acc.client
          .sendP2pSignalEncrypted({
            dmId,
            targetUserId,
            transferId,
            signalType: "ice_candidate",
            epoch,
            payload: { candidate: ev.candidate },
          })
          .catch(() => {});
      };

      dc.onopen = () => {
        void (async () => {
          try {
            const totalSize = dto.size_bytes;
            let offset = 0;
            let idx = 0;
            while (offset < totalSize || (totalSize === 0 && idx === 0)) {
              if (!tx || tx.cancelled) return;
              if (dc.bufferedAmount > DC_HIGH_WATER_MARK) {
                await waitForBufferDrain(dc, DC_LOW_WATER_MARK, () => Boolean(!tx || tx.cancelled));
                if (!tx || tx.cancelled) return;
              }
              const chunkLen = Math.min(P2P_CHUNK_SIZE, Math.max(0, totalSize - offset));
              const slice =
                totalSize === 0
                  ? new Uint8Array(0)
                  : await readApprovedFileChunk(dto.token, offset, chunkLen);
              const nextOffset = offset + slice.byteLength;
              const isFinal = totalSize === 0 || nextOffset >= totalSize || slice.byteLength === 0;
              const frame = await acc.client.crypto.encodeP2pChunk({
                transferId,
                fileKey,
                chunkIndex: idx,
                plaintext: slice,
                isFinal,
              });
              const frameBuf = new ArrayBuffer(frame.byteLength);
              new Uint8Array(frameBuf).set(frame);
              dc.send(frameBuf);
              offset = nextOffset;
              idx += 1;
              this.emit({
                transferId,
                filename: safeName,
                direction: "send",
                bytesDone: offset,
                bytesTotal: totalSize,
                status: isFinal ? "done" : "transferring",
              });
              if (isFinal) break;
            }
            await waitForBufferDrain(dc, 0, () => Boolean(!tx || tx.cancelled), 10_000);
          } catch (err) {
            this.emit({
              transferId,
              filename: safeName,
              direction: "send",
              bytesDone: 0,
              bytesTotal: dto.size_bytes,
              status: "error",
              error: String(err),
            });
          } finally {
            await releaseApprovedFileToken(dto.token);
            fileKey.fill(0);
            pc?.close();
            this.transfers.delete(transferId);
          }
        })();
      };

      handedToDc = true;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await acc.client.sendP2pSignalEncrypted({
        dmId,
        targetUserId,
        transferId,
        signalType: "offer",
        epoch,
        payload: {
          transfer_id: transferId,
          filename: safeName,
          size_bytes: dto.size_bytes,
          sha384,
          file_key_b64: b64Encode(fileKey),
          mime: dto.mime_guess || "application/octet-stream",
          chunk_size: P2P_CHUNK_SIZE,
          sdp: offer.sdp,
        },
      });
    } catch (err) {
      if (tx) tx.cancelled = true;
      handedToDc = false;
      fileKey.fill(0);
      pc?.close();
      this.transfers.delete(transferId);
      throw err;
    } finally {
      if (!handedToDc) {
        await releaseApprovedFileToken(dto.token);
      }
    }
  }

  async acceptOffer(transferId: string): Promise<void> {
    const pending = this.pendingOffers.get(transferId);
    if (!pending) return;
    this.pendingOffers.delete(transferId);

    const { acc, offer, bufferedIce } = pending;
    if (offer.sizeBytes > MAX_P2P_FILE_BYTES) {
      throw new Error(`Offered P2P file exceeds ${MAX_P2P_FILE_BYTES / (1024 * 1024)} MiB limit`);
    }

    const fileKey = b64Decode(offer.fileKeyB64);
    if (fileKey.byteLength !== 32) {
      fileKey.fill(0);
      throw new Error("Invalid P2P file key length (expected 32 bytes)");
    }
    const iceServers = await acc.client.getIceServers().catch(() => []);
    const dmMeta = acc.dms.find((d) => d.dm_id === offer.dmId || d.channel_id === offer.dmId);
    const iceSel = selectSafeIceConfig(iceServers as any[], dmMeta);
    if (iceSel.mode === "blocked_no_turn" || !iceSel.rtcConfig) {
      fileKey.fill(0);
      throw new Error(
        "Direct P2P file receive is blocked on non-peered DMs without a TURN relay to protect your IP. Ask the sender for a smaller encrypted attachment or link, or ask your admin to enable a TURN relay.",
      );
    }
    const pc = new RTCPeerConnection(iceSel.rtcConfig as RTCConfiguration);
    const diskStreaming = isTauriRuntime();
    let tx: ActiveTransfer;
    try {
      if (diskStreaming) {
        await p2pRecvOpen({
          transferId,
          suggestedFilename: offer.filename,
          expectedSize: offer.sizeBytes,
          expectedSha384: offer.sha384.toLowerCase(),
        });
      }
      tx = {
        pc,
        acc,
        dmId: offer.dmId,
        peerUserId: offer.senderUserId,
        epoch: offer.epoch,
        fileKey,
        cancelled: false,
        diskStreaming,
        chunks: [],
        expectedIndex: 0,
        expectedSha384: offer.sha384.toLowerCase(),
        filename: offer.filename,
        sizeBytes: offer.sizeBytes,
        receivedBytes: 0,
        queue: createSequentialQueue(),
      };
      this.transfers.set(transferId, tx);
    } catch (err) {
      if (diskStreaming) void p2pRecvAbort(transferId).catch(() => {});
      pc.close();
      fileKey.fill(0);
      throw err;
    }
    this.emit({
      transferId,
      filename: tx.filename,
      direction: "receive",
      bytesDone: 0,
      bytesTotal: tx.sizeBytes,
      status: "negotiating",
    });

    pc.onicecandidate = (ev) => {
      if (!ev.candidate || tx.cancelled) return;
      if (iceSel.mode === "relay_only") {
        const c = String(ev.candidate.candidate || "").toLowerCase();
        if (!c.includes(" typ relay")) return;
      }
      void acc.client
        .sendP2pSignalEncrypted({
          dmId: offer.dmId,
          targetUserId: offer.senderUserId,
          transferId,
          signalType: "ice_candidate",
          epoch: offer.epoch,
          payload: { candidate: ev.candidate },
        })
        .catch(() => {});
    };

    pc.ondatachannel = (ev) => {
      const dc = ev.channel;
      dc.binaryType = "arraybuffer";
      dc.onmessage = (msgEv) => {
        if (tx.cancelled) return;
        const frame = new Uint8Array(msgEv.data as ArrayBuffer);
        void tx.queue.enqueue(async () => {
          if (tx.cancelled) return;
          try {
            const { plaintext, isFinal } = await acc.client.crypto.decodeP2pChunk({
              transferId,
              fileKey: tx.fileKey,
              expectedChunkIndex: tx.expectedIndex,
              frame,
            });
            validateIncomingChunkSize(tx.receivedBytes, plaintext.byteLength, tx.sizeBytes);
            tx.expectedIndex += 1;
            if (tx.diskStreaming) {
              await p2pRecvWriteChunk(transferId, plaintext);
            } else {
              tx.chunks.push(plaintext);
            }
            tx.receivedBytes += plaintext.byteLength;
            this.emit({
              transferId,
              filename: tx.filename,
              direction: "receive",
              bytesDone: tx.receivedBytes,
              bytesTotal: tx.sizeBytes,
              status: "transferring",
            });
            if (isFinal) {
              if (tx.sizeBytes > 0 && tx.receivedBytes !== tx.sizeBytes) {
                throw new Error(
                  `P2P file size mismatch: expected ${tx.sizeBytes}, received ${tx.receivedBytes}`,
                );
              }
              const safeName = sanitizeDownloadFilename(tx.filename);
              if (tx.diskStreaming) {
                await p2pRecvFinalizeToSave(transferId);
              } else {
                const combined = new Uint8Array(tx.receivedBytes);
                let off = 0;
                for (let i = 0; i < tx.chunks.length; i += 1) {
                  const c = tx.chunks[i];
                  combined.set(c, off);
                  off += c.byteLength;
                  tx.chunks[i] = new Uint8Array(0);
                }
                tx.chunks = [];
                const digest = hexEncode(await acc.client.crypto.sha384(combined));
                if (digest !== tx.expectedSha384) {
                  throw new Error("P2P file SHA-384 integrity mismatch");
                }
                const url = URL.createObjectURL(
                  new Blob([combined], { type: "application/octet-stream" }),
                );
                const a = document.createElement("a");
                a.href = url;
                a.download = safeName;
                a.click();
                window.setTimeout(() => URL.revokeObjectURL(url), 5000);
              }
              this.emit({
                transferId,
                filename: safeName,
                direction: "receive",
                bytesDone: tx.receivedBytes,
                bytesTotal: tx.sizeBytes,
                status: "done",
              });
              tx.fileKey.fill(0);
              pc.close();
              this.transfers.delete(transferId);
            }
          } catch (err) {
            tx.cancelled = true;
            tx.chunks = [];
            if (tx.diskStreaming) void p2pRecvAbort(transferId);
            tx.fileKey.fill(0);
            pc.close();
            this.transfers.delete(transferId);
            this.emit({
              transferId,
              filename: tx.filename,
              direction: "receive",
              bytesDone: tx.receivedBytes,
              bytesTotal: tx.sizeBytes,
              status: "error",
              error: String(err),
            });
          }
        });
      };
    };

    try {
      await pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
      for (const cand of bufferedIce) {
        await pc.addIceCandidate(cand).catch(() => {});
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await acc.client.sendP2pSignalEncrypted({
        dmId: offer.dmId,
        targetUserId: offer.senderUserId,
        transferId,
        signalType: "sdp_answer",
        epoch: offer.epoch,
        payload: { sdp: answer.sdp },
      });
    } catch (err) {
      tx.cancelled = true;
      tx.chunks = [];
      if (tx.diskStreaming) void p2pRecvAbort(transferId);
      tx.fileKey.fill(0);
      pc.close();
      this.transfers.delete(transferId);
      throw err;
    }
  }

  async declineOffer(transferId: string): Promise<void> {
    const pending = this.pendingOffers.get(transferId);
    if (!pending) return;
    this.pendingOffers.delete(transferId);
    await pending.acc.client
      .sendP2pSignalEncrypted({
        dmId: pending.offer.dmId,
        targetUserId: pending.offer.senderUserId,
        transferId,
        signalType: "decline",
        epoch: pending.offer.epoch,
        payload: {},
      })
      .catch(() => {});
  }

  async handleIncomingSignal(
    acc: AccountRuntimeState,
    eventPayload: Record<string, any>,
  ): Promise<void> {
    const plainBytes = await acc.client.decryptP2pSignalEvent(eventPayload);
    const data = JSON.parse(utf8Decode(plainBytes)) as Record<string, any>;
    const transferId = String(eventPayload.transfer_id);
    const dmId = String(eventPayload.dm_id);
    const senderUserId = String(eventPayload.sender_user_id);
    const epoch = Number(eventPayload.epoch);
    const sigType = String(eventPayload.signal_type);

    if (sigType === "offer") {
      const sizeBytes = Number(data.size_bytes ?? -1);
      const sha384 = String(data.sha384 ?? "").trim().toLowerCase();
      const fileKeyB64 = String(data.file_key_b64 ?? "");
      const sdp = String(data.sdp ?? "");
      if (!Number.isInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > MAX_P2P_FILE_BYTES) {
        throw new Error(`Rejected incoming P2P offer with invalid size (${sizeBytes} bytes)`);
      }
      if (!SHA384_HEX_RE.test(sha384) || !fileKeyB64 || !sdp) {
        throw new Error("Rejected malformed incoming P2P offer");
      }
      const keyBytes = b64Decode(fileKeyB64);
      const validKeyLen = keyBytes.byteLength === 32;
      keyBytes.fill(0);
      if (!validKeyLen) {
        throw new Error("Rejected incoming P2P offer with invalid key length");
      }
      if (this.pendingOffers.size >= MAX_PENDING_OFFERS) {
        const oldestKey = this.pendingOffers.keys().next().value;
        if (oldestKey) this.pendingOffers.delete(oldestKey);
      }
      const senderName =
        acc.friends.find((f) => f.peer_user_id === senderUserId)?.display_name ||
        acc.friends.find((f) => f.peer_user_id === senderUserId)?.peer_handle ||
        senderUserId.slice(0, 8);
      const offer: IncomingP2pOffer = {
        transferId,
        accountKey: acc.accountKey,
        dmId,
        senderUserId,
        senderName,
        epoch,
        filename: sanitizeDownloadFilename(String(data.filename || "download.bin")),
        sizeBytes,
        sha384,
        fileKeyB64,
        sdp,
      };
      this.pendingOffers.set(transferId, { acc, offer, bufferedIce: [] });
      for (const fn of this.offerListeners) fn(offer);
      return;
    }

    if (sigType === "sdp_answer" || sigType === "answer") {
      const tx = this.transfers.get(transferId);
      if (tx && tx.dmId === dmId && tx.peerUserId === senderUserId) {
        await tx.pc.setRemoteDescription({ type: "answer", sdp: String(data.sdp) });
      }
      return;
    }

    if (sigType === "ice_candidate" || sigType === "ice") {
      if (!data.candidate) return;
      const tx = this.transfers.get(transferId);
      if (tx && tx.dmId === dmId && tx.peerUserId === senderUserId) {
        await tx.pc.addIceCandidate(data.candidate as RTCIceCandidateInit);
        return;
      }
      const pending = this.pendingOffers.get(transferId);
      if (
        pending &&
        pending.offer.dmId === dmId &&
        pending.offer.senderUserId === senderUserId &&
        pending.bufferedIce.length < 64
      ) {
        pending.bufferedIce.push(data.candidate as RTCIceCandidateInit);
      }
      return;
    }

    if (sigType === "decline" || sigType === "cancel") {
      const pending = this.pendingOffers.get(transferId);
      if (pending && pending.offer.dmId === dmId && pending.offer.senderUserId === senderUserId) {
        this.pendingOffers.delete(transferId);
      }
      const tx = this.transfers.get(transferId);
      if (tx && tx.dmId === dmId && tx.peerUserId === senderUserId) {
        tx.cancelled = true;
        tx.chunks = [];
        if (tx.diskStreaming) void p2pRecvAbort(transferId);
        tx.pc.close();
        tx.fileKey.fill(0);
        this.transfers.delete(transferId);
        const prev = this.progressList.get(transferId);
        if (prev) {
          this.emit({
            ...prev,
            status: sigType === "decline" ? "error" : "cancelled",
            error: sigType === "decline" ? "Declined by peer" : undefined,
          });
        }
      }
    }
  }
}
