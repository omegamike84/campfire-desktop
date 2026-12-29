import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { isOpaqueKeyHandle, CFKH_MAGIC } from "../../campfire-sdk/ts/src/provider.ts";
import { hashBlobSha384Streaming } from "../src/services/p2pTransfer.ts";

test("hashBlobSha384Streaming matches native SHA-384 on empty, small, and >4 MiB blobs", async () => {
  // Empty blob
  const emptyBlob = new Blob([]);
  const emptyExpected = createHash("sha384").update(Buffer.alloc(0)).digest("hex");
  assert.equal(await hashBlobSha384Streaming(emptyBlob), emptyExpected);

  // Small unaligned blob (137 bytes)
  const smallBytes = new Uint8Array(137);
  for (let i = 0; i < smallBytes.length; i += 1) smallBytes[i] = (i * 37 + 13) & 0xff;
  const smallExpected = createHash("sha384").update(smallBytes).digest("hex");
  assert.equal(await hashBlobSha384Streaming(new Blob([smallBytes])), smallExpected);

  // >4 MiB blob (5 MiB + 73 bytes to cross 64 KiB slice boundaries cleanly)
  const largeSize = 5 * 1024 * 1024 + 73;
  const largeBytes = new Uint8Array(largeSize);
  for (let i = 0; i < largeSize; i += 1) largeBytes[i] = (i * 7 + (i >> 8)) & 0xff;
  const largeExpected = createHash("sha384").update(largeBytes).digest("hex");
  assert.equal(await hashBlobSha384Streaming(new Blob([largeBytes])), largeExpected);
});

test("isOpaqueKeyHandle recognizes 24-byte CFKHv1 handles and rejects raw keys", () => {
  const valid = new Uint8Array(24);
  valid.set(CFKH_MAGIC, 0);
  valid.fill(0xab, 8);
  assert.equal(isOpaqueKeyHandle(valid), true);

  assert.equal(isOpaqueKeyHandle(new Uint8Array(32)), false);
  assert.equal(isOpaqueKeyHandle(new Uint8Array(24)), false);
  assert.equal(isOpaqueKeyHandle(null), false);
  assert.equal(isOpaqueKeyHandle(undefined), false);
});
