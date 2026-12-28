#!/usr/bin/env node
/**
 * Live end-to-end integration verification for Campfire Desktop's SDK layer
 * (`CampfirePortableClient` from `@campfire/sdk/browser` + `createNodeCryptoProvider()`).
 *
 * Spawns an ephemeral local `campfire-server` via uvicorn on 127.0.0.1:<free-port>
 * backed by a fresh temp SQLite database + temp uploads directory, executes real
 * client/server flows across all core, collaboration, user-settings, and admin
 * endpoints, and asserts zero plaintext leaks in the raw SQLite DB (+ WAL) files.
 *
 * Run:
 *   node test/live_e2e_server.mjs
 *
 * Apache-2.0 License.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import nodeCrypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CampfirePortableClient } from "@campfire/sdk/browser";
import { createNodeCryptoProvider, crypto as sdkCrypto } from "@campfire/sdk";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const SERVER_VENV_PYTHON = path.join(REPO_ROOT, "campfire-server", ".venv", "bin", "python");

const SECRET_MESSAGE_TEXT = "CAMPFIRE_E2EE_SECRET_MSG_9f3a7c1e2b4d";
const SECRET_EDITED_TEXT = "CAMPFIRE_E2EE_EDITED_MSG_4a8b1c9d2e7f";
const SECRET_POLL_QUESTION = "CAMPFIRE_E2EE_POLL_Q_6c2e8a1b5f9d";
const SECRET_POLL_OPT_1 = "CAMPFIRE_E2EE_POLL_OPT1_7d4f2a8c";
const SECRET_POLL_OPT_2 = "CAMPFIRE_E2EE_POLL_OPT2_3b9e6d1a";
const SECRET_REACTION_EMOJI = "CAMPFIRE_E2EE_REACT_5e1a9c3f";
const SECRET_TRACE_NOTE = "CAMPFIRE_E2EE_TRACE_NOTE_2c8e4a6f";
const SECRET_SPARK_NOTE = "CAMPFIRE_E2EE_SPARK_NOTE_8d1f5b3a";

// Inline Python server bootstrap mirroring campfire-server/tests/test_api_phase1.py's
// _SqliteTestDb + _AsyncSessionAdapter because campfire-server/.venv ships psycopg
// (Postgres) rather than aiosqlite.
const PYTHON_BOOTSTRAP = String.raw`
import os, secrets, sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import uvicorn
from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session as SyncSession
from sqlalchemy.pool import StaticPool

from campfire_server.config import Settings
from campfire_server.db.models import Base, Invite
from campfire_server.main import create_app
from campfire_server.security.tokens import hash_invite_code, invite_code_prefix


class _AsyncSessionAdapter:
    def __init__(self, sync_session: SyncSession) -> None:
        self._s = sync_session

    def add(self, instance: object) -> None:
        self._s.add(instance)

    def add_all(self, instances: Any) -> None:
        self._s.add_all(instances)

    async def execute(self, statement: Any, *args: Any, **kwargs: Any) -> Any:
        return self._s.execute(statement, *args, **kwargs)

    async def get(self, entity: Any, ident: Any, *args: Any, **kwargs: Any) -> Any:
        return self._s.get(entity, ident, *args, **kwargs)

    async def flush(self) -> None:
        self._s.flush()

    async def commit(self) -> None:
        self._s.commit()

    async def rollback(self) -> None:
        self._s.rollback()

    async def refresh(self, instance: object) -> None:
        self._s.refresh(instance)

    async def delete(self, instance: object) -> None:
        self._s.delete(instance)

    async def close(self) -> None:
        self._s.close()

    @asynccontextmanager
    async def begin_nested(self) -> AsyncIterator[Any]:
        with self._s.begin_nested() as sp:
            yield sp


class _SqliteFileDb:
    def __init__(self, db_path: str) -> None:
        self.engine: Engine = create_engine(
            f"sqlite:///{db_path}",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )

        @event.listens_for(self.engine, "connect")
        def _enable_sqlite_fks(dbapi_conn: Any, _connection_record: Any) -> None:
            cursor = dbapi_conn.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.close()

        Base.metadata.create_all(self.engine)

    @asynccontextmanager
    async def session_factory(self) -> AsyncIterator[_AsyncSessionAdapter]:
        raw = SyncSession(bind=self.engine, expire_on_commit=False)
        try:
            yield _AsyncSessionAdapter(raw)
        finally:
            raw.close()


db_path = os.environ["CAMPFIRE_E2E_DB_PATH"]
uploads_dir = Path(os.environ["CAMPFIRE_E2E_UPLOADS_DIR"])
port = int(os.environ["CAMPFIRE_E2E_PORT"])

db = _SqliteFileDb(db_path)
cfg = Settings(
    community_name="Campfire E2E Test",
    home_domain="e2e.campfire.local",
    require_invite=True,
    dev_mode=False,
    secret_key=os.urandom(32).hex(),
    database_url=f"sqlite:///{db_path}",
    uploads_dir=uploads_dir,
    livekit_public_url="wss://127.0.0.1:7880",
    livekit_api_key="e2e_test_key",
    livekit_api_secret=os.urandom(24).hex(),
    log_level="WARNING",
)
app = create_app(cfg, session_factory=db.session_factory)
# Mint a single-use owner bootstrap invite exactly like campfire_server.cli create-owner.
owner_invite_code = secrets.token_urlsafe(24)
with SyncSession(bind=db.engine) as seed_session:
    seed_session.add(
        Invite(
            id=uuid4(),
            code_hash=hash_invite_code(owner_invite_code),
            code_prefix=invite_code_prefix(owner_invite_code),
            created_by=None,
            grants_role="owner",
            expires_at=datetime.now(UTC) + timedelta(hours=24),
            max_uses=1,
            use_count=0,
            revoked=False,
        )
    )
    seed_session.commit()
print(f"OWNER_INVITE={owner_invite_code}", flush=True)
print(f"READY http://127.0.0.1:{port}", flush=True)
uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
`;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to resolve ephemeral loopback port")));
        return;
      }
      srv.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

async function waitForHealth(baseUrl, child, getLogs, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `campfire-server exited early (code=${child.exitCode}):\n${getLogs()}`,
      );
    }
    try {
      const resp = await fetch(`${baseUrl}/api/v1/info`);
      if (resp.ok) return;
      lastErr = new Error(`HTTP ${resp.status} from /api/v1/info`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(
    `Timed out waiting for campfire-server at ${baseUrl}: ${lastErr}\n${getLogs()}`,
  );
}

function formatError(err) {
  if (!err || typeof err !== "object") return String(err);
  const parts = [err.message || String(err)];
  if ("status" in err && err.status !== undefined) parts.push(`status=${err.status}`);
  if ("body" in err && err.body !== undefined) parts.push(`body=${JSON.stringify(err.body)}`);
  if ("detail" in err && err.detail !== undefined) parts.push(`detail=${JSON.stringify(err.detail)}`);
  return parts.join(" | ");
}

function buildEncryptedPollPayload(client, channelId, cek, epoch) {
  const pollId = nodeCrypto.randomUUID();
  const messageId = nodeCrypto.randomUUID();
  const opt1Id = nodeCrypto.randomUUID();
  const opt2Id = nodeCrypto.randomUUID();

  const chBuf = Buffer.from(channelId, "utf8");
  const pidBuf = Buffer.from(pollId, "utf8");
  const midBuf = Buffer.from(messageId, "utf8");
  const epBuf = Buffer.from(String(epoch), "ascii");
  const pipe = Buffer.from("|", "utf8");

  const qAad = Buffer.concat([
    sdkCrypto.POLL_QUESTION_AAD_PREFIX,
    chBuf,
    pipe,
    pidBuf,
    pipe,
    midBuf,
    pipe,
    epBuf,
  ]);
  const qNonce = nodeCrypto.randomBytes(12);
  const qKey = sdkCrypto.deriveObjectKey(cek, qNonce, pollId);
  const qCt = sdkCrypto.aeadEncrypt(
    qKey,
    qNonce,
    Buffer.from(SECRET_POLL_QUESTION, "utf8"),
    qAad,
  );

  const rawOptions = [
    { id: opt1Id, position: 0, label: SECRET_POLL_OPT_1 },
    { id: opt2Id, position: 1, label: SECRET_POLL_OPT_2 },
  ];
  const encodedOptions = rawOptions.map((opt) => {
    const nonce = nodeCrypto.randomBytes(12);
    const key = sdkCrypto.deriveObjectKey(cek, nonce, opt.id);
    const aad = Buffer.concat([
      sdkCrypto.POLL_OPTION_AAD_PREFIX,
      chBuf,
      pipe,
      pidBuf,
      pipe,
      Buffer.from(opt.id, "utf8"),
      pipe,
      Buffer.from(String(opt.position), "ascii"),
      pipe,
      epBuf,
    ]);
    const ct = sdkCrypto.aeadEncrypt(key, nonce, Buffer.from(opt.label, "utf8"), aad);
    return {
      id: opt.id,
      position: opt.position,
      nonce,
      ct,
    };
  });

  // Canonical SHA-384 options hash sorted lexicographically by lowercase option_id UTF-8.
  const sorted = [...encodedOptions].sort((a, b) =>
    Buffer.from(a.id.toLowerCase(), "utf8").compare(Buffer.from(b.id.toLowerCase(), "utf8")),
  );
  const hasher = nodeCrypto.createHash("sha384");
  for (const opt of sorted) {
    const posBe = Buffer.alloc(4);
    posBe.writeUInt32BE(opt.position, 0);
    const lenBe = Buffer.alloc(4);
    lenBe.writeUInt32BE(opt.ct.length, 0);
    hasher.update(Buffer.from(opt.id.toLowerCase(), "utf8"));
    hasher.update(pipe);
    hasher.update(posBe);
    hasher.update(pipe);
    hasher.update(opt.nonce);
    hasher.update(lenBe);
    hasher.update(opt.ct);
  }
  const optionsHash = hasher.digest();

  const qLenBe = Buffer.alloc(4);
  qLenBe.writeUInt32BE(qCt.length, 0);
  const sigPayload = Buffer.concat([
    qAad,
    pipe,
    Buffer.from("0", "ascii"), // allows_multi_select = false
    pipe,
    Buffer.alloc(0), // closes_at_iso = ""
    pipe,
    qNonce,
    qLenBe,
    qCt,
    pipe,
    optionsHash,
  ]);
  const senderSig = sdkCrypto.sigSign(
    client.sigKeypair.privateKey,
    sigPayload,
    sdkCrypto.POLL_SIG_DOMAIN,
  );

  return {
    pollId,
    opt1Id,
    payload: {
      id: pollId,
      message_id: messageId,
      sender_device_id: client.deviceId,
      epoch,
      question_ciphertext: qCt.toString("base64"),
      question_nonce: qNonce.toString("base64"),
      sender_sig: Buffer.from(senderSig).toString("base64"),
      allows_multi_select: false,
      options: encodedOptions.map((opt) => ({
        id: opt.id,
        position: opt.position,
        label_ciphertext: opt.ct.toString("base64"),
        label_nonce: opt.nonce.toString("base64"),
      })),
    },
  };
}

async function run() {
  if (!fs.existsSync(SERVER_VENV_PYTHON)) {
    throw new Error(`campfire-server venv python not found at ${SERVER_VENV_PYTHON}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "campfire-desktop-e2e-"));
  const dbPath = path.join(tmpDir, "campfire.sqlite3");
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });

  let child = null;
  const serverLogs = [];
  const results = [];
  const failures = [];

  async function step(name, fn) {
    try {
      const detail = await fn();
      results.push({ name, ok: true, detail });
      console.log(`PASS  ${name}${detail ? ` (${detail})` : ""}`);
    } catch (err) {
      const msg = formatError(err);
      results.push({ name, ok: false, detail: msg });
      failures.push({ name, err, msg });
      console.error(`FAIL  ${name}: ${msg}`);
    }
  }

  try {
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    console.log(`Starting ephemeral campfire-server at ${baseUrl} (db=${dbPath})...`);

    child = spawn(SERVER_VENV_PYTHON, ["-c", PYTHON_BOOTSTRAP], {
      env: {
        ...process.env,
        CAMPFIRE_E2E_DB_PATH: dbPath,
        CAMPFIRE_E2E_UPLOADS_DIR: uploadsDir,
        CAMPFIRE_E2E_PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => serverLogs.push(d.toString("utf8")));
    child.stderr.on("data", (d) => serverLogs.push(d.toString("utf8")));

    await waitForHealth(baseUrl, child, () => serverLogs.join(""));
    const inviteMatch = serverLogs.join("").match(/OWNER_INVITE=([^\r\n]+)/);
    if (!inviteMatch) {
      throw new Error(`Failed to capture OWNER_INVITE from bootstrap output:\n${serverLogs.join("")}`);
    }
    const ownerInviteCode = inviteMatch[1].trim();
    console.log("Ephemeral campfire-server is ready.\n");

    const cryptoProvider = createNodeCryptoProvider();
    const owner = new CampfirePortableClient(baseUrl, { cryptoProvider });
    const member = new CampfirePortableClient(baseUrl, { cryptoProvider });

    let inviteCode = "";
    let channelId = "";
    let channelCek = null;
    let channelEpoch = 1;
    let sentMessageId = "";
    let pollId = "";
    let pollOpt1Id = "";
    let reactionSlotId = "";

    // 1. Server info + TOFU pin verification
    await step("1. getInfo() + TOFU pin verification", async () => {
      const info1 = await owner.getInfo(true);
      assert.equal(info1.api_version, "v1");
      assert.ok(info1.server_sig_public_key, "missing server_sig_public_key");
      assert.ok(info1.server_sig_fingerprint_sha384, "missing server_sig_fingerprint_sha384");
      const info2 = await owner.getInfo(true);
      assert.equal(info2.server_sig_public_key, info1.server_sig_public_key);
      assert.equal(info2.server_sig_fingerprint_sha384, info1.server_sig_fingerprint_sha384);
      return `community="${info1.community_name}", domain=${info1.home_domain}`;
    });

    // 2. Register Owner -> createInvite -> Register Member
    await step("2. Register Owner (bootstrap invite)", async () => {
      const res = await owner.register({
        username: "owner_e2e",
        displayName: "Owner E2E",
        password: "OwnerStrongPassword!123",
        recoveryKey: "owner-recovery-key-0123456789abcdef",
        inviteCode: ownerInviteCode,
        deviceLabel: "Desktop E2E Owner",
      });
      assert.equal(res.user.role, "owner");
      assert.ok(owner.userId);
      assert.ok(owner.getAccessToken());
      return `user_id=${owner.userId}, role=${res.user.role}`;
    });

    await step("2b. Owner createInvite()", async () => {
      const inv = await owner.createInvite({ grants_role: "member", max_uses: 2, expires_in_hours: 24 });
      inviteCode = inv.code;
      assert.ok(inviteCode && typeof inviteCode === "string");
      return `invite_id=${inv.id}`;
    });

    await step("2c. Register Member with invite code", async () => {
      await member.getInfo(true);
      const res = await member.register({
        username: "member_e2e",
        displayName: "Member E2E",
        password: "MemberStrongPassword!123",
        recoveryKey: "member-recovery-key-0123456789abcdef",
        inviteCode,
        deviceLabel: "Desktop E2E Member",
      });
      assert.equal(res.user.role, "member");
      assert.ok(member.userId);
      return `user_id=${member.userId}, role=${res.user.role}`;
    });

    // 3. Create channel + wrap/unwrap CEK + send/list/edit/delete E2EE messages
    await step("3a. Create channel (max_occupants=16) + wrap/unwrap CEK", async () => {
      const ch = await owner.createChannel({
        name: "e2ee-smoke",
        type: "text",
        is_private: false,
        max_occupants: 16,
        creator_device_id: owner.deviceId,
      });
      assert.equal(ch.max_occupants, 16);
      channelId = ch.id;
      channelEpoch = ch.current_key_epoch ?? 1;
      channelCek = await owner.wrapAndUploadCek(channelId, channelEpoch);
      const unwrapped = await member.fetchAndUnwrapEnvelopes(channelId, channelEpoch);
      assert.ok(unwrapped >= 1, `expected member to unwrap >=1 envelope, got ${unwrapped}`);
      const memberCek = member.getChannelCek(channelId, channelEpoch);
      assert.deepEqual(memberCek, channelCek);
      return `channel_id=${channelId}, epoch=${channelEpoch}`;
    });

    await step("3b. sendMessage / listMessages / editMessage / deleteMessage", async () => {
      const sent = await owner.sendMessage(channelId, SECRET_MESSAGE_TEXT, {
        epoch: channelEpoch,
      });
      sentMessageId = sent.id;
      assert.ok(sentMessageId);

      const list1 = await member.listMessages(channelId, 20);
      const found1 = list1.find((m) => m.id === sentMessageId);
      assert.ok(found1, "member did not receive sent message");
      assert.equal(found1.envelope.body, SECRET_MESSAGE_TEXT);
      assert.equal(found1.signature_valid, true);

      await owner.editMessage(channelId, sentMessageId, SECRET_EDITED_TEXT, channelEpoch);
      const list2 = await member.listMessages(channelId, 20);
      const found2 = list2.find((m) => m.id === sentMessageId);
      assert.ok(found2, "member did not receive edited message");
      assert.equal(found2.envelope.body, SECRET_EDITED_TEXT);
      assert.equal(found2.signature_valid, true);

      // Send a second message and delete it so the edited message also remains for DB leak testing
      const toDelete = await owner.sendMessage(channelId, "CAMPFIRE_E2EE_DELETE_ME_112233", {
        epoch: channelEpoch,
      });
      await owner.deleteMessage(channelId, toDelete.id);
      const list3 = await member.listMessages(channelId, 20);
      assert.ok(!list3.find((m) => m.id === toDelete.id), "deleted message still returned");
      return `sent=${sentMessageId}, sig_valid=true, edited & deleted verified`;
    });

    // 4. Polls, Reactions, Traces, Hearth Sparks
    await step("4a. Polls (createPoll -> votePoll -> closePoll)", async () => {
      const { pollId: pid, opt1Id, payload } = buildEncryptedPollPayload(
        owner,
        channelId,
        channelCek,
        channelEpoch,
      );
      pollId = pid;
      pollOpt1Id = opt1Id;
      const created = await owner.createPoll(channelId, payload);
      assert.equal(created.id, pollId);

      const voted = await member.votePoll(pollId, pollOpt1Id);
      assert.ok(voted);

      const closed = await owner.closePoll(pollId);
      assert.ok(closed.closed_at, "expected closed_at after closePoll");
      return `poll_id=${pollId}`;
    });

    await step("4b. Reactions (addReaction -> removeReaction)", async () => {
      const rKey = nodeCrypto
        .createHash("sha384")
        .update(Buffer.concat([channelCek, Buffer.from("campfire-react-slot", "utf8")]))
        .digest()
        .subarray(0, 32);
      reactionSlotId = nodeCrypto
        .createHmac("sha384", rKey)
        .update(SECRET_REACTION_EMOJI)
        .digest("hex")
        .slice(0, 32);
      const nonce = nodeCrypto.randomBytes(12);
      const objKey = sdkCrypto.deriveObjectKey(channelCek, nonce, sentMessageId);
      const ct = sdkCrypto.aeadEncrypt(
        objKey,
        nonce,
        Buffer.from(SECRET_REACTION_EMOJI, "utf8"),
        Buffer.from(`campfire-reaction-aad-v1|${channelId}|${sentMessageId}|${reactionSlotId}|${channelEpoch}`, "utf8"),
      );
      const added = await member.addReaction(channelId, sentMessageId, {
        reaction_slot_id: reactionSlotId,
        ciphertext_emoji: ct.toString("base64"),
        nonce: nonce.toString("base64"),
        epoch: channelEpoch,
      });
      assert.ok(added.reactions.length >= 1);

      const removed = await member.removeReaction(channelId, sentMessageId, reactionSlotId);
      assert.equal(removed, undefined, "DELETE reaction returns 204 No Content");
      const verifyResp = await fetch(
        `${baseUrl}/api/v1/channels/${channelId}/messages?limit=20`,
        { headers: { Authorization: `Bearer ${member.getAccessToken()}` } },
      );
      assert.equal(verifyResp.status, 200);
      const msgs = await verifyResp.json();
      const targetMsg = msgs.find((m) => m.id === sentMessageId);
      assert.ok(targetMsg, "target message missing from channel messages");
      assert.equal((targetMsg.reactions ?? []).length, 0);
      return `slot=${reactionSlotId}, verified 0 after remove (204)`;
    });

    await step("4c. Traces (createChannelTrace -> listChannelTraces)", async () => {
      const traceId = nodeCrypto.randomUUID();
      const enc = sdkCrypto.encryptTrace({
        cek: channelCek,
        channelId,
        traceId,
        surfaceId: "Trace_noticeboard_01",
        authorId: owner.userId,
        epoch: channelEpoch,
        meta: { v: 1, kind: "pin_note", text: SECRET_TRACE_NOTE },
        senderIkSigPriv: owner.sigKeypair.privateKey,
      });
      const created = await owner.createChannelTrace(channelId, {
        traceId,
        surfaceId: "Trace_noticeboard_01",
        traceKind: "pin_note",
        epoch: channelEpoch,
        metaNonce: enc.metaNonce.toString("base64"),
        metaCiphertext: enc.metaCiphertext.toString("base64"),
        senderSig: enc.senderSig.toString("base64"),
        expectedBlobBytes: 0,
        ttlHours: 24,
      });
      assert.equal(created.trace_id, traceId);

      const listed = await member.listChannelTraces(channelId);
      assert.ok(listed.traces.some((t) => t.trace_id === traceId));
      return `trace_id=${traceId}, count=${listed.traces.length}`;
    });

    await step("4d. Hearth Sparks (lightSpark -> getHearthStatus)", async () => {
      const sparkId = nodeCrypto.randomUUID();
      const enc = sdkCrypto.encryptSparkNote({
        cek: channelCek,
        channelId,
        sparkId,
        userId: owner.userId,
        epoch: channelEpoch,
        noteText: SECRET_SPARK_NOTE,
        senderIkSigPriv: owner.sigKeypair.privateKey,
      });
      const spark = await owner.lightSpark(channelId, {
        ttlMinutes: 20,
        sparkId,
        epoch: channelEpoch,
        noteNonce: enc.nonce.toString("base64"),
        noteCiphertext: enc.ciphertext.toString("base64"),
        senderSig: enc.senderSig.toString("base64"),
      });
      assert.equal(spark.channel_id, channelId);

      const status = await member.getHearthStatus();
      assert.ok(Array.isArray(status.sparks));
      assert.ok(status.sparks.some((s) => s.channel_id === channelId));
      return `sparks=${status.sparks.length}`;
    });

    // 5. User Settings
    await step("5a. getAuthMe()", async () => {
      const me = await owner.getAuthMe();
      assert.equal(me.user.id, owner.userId);
      assert.equal(me.device_id, owner.deviceId);
      return `device_id=${me.device_id}`;
    });

    await step("5b. getMfaStatus() -> enrollMfa()", async () => {
      const st = await owner.getMfaStatus();
      assert.equal(typeof st.mfa_enabled, "boolean");
      const enr = await owner.enrollMfa();
      assert.ok(enr.secret_b32 && enr.pending_enrollment_token);
      return `mfa_enabled=${st.mfa_enabled}`;
    });

    await step("5c. listMyDevices()", async () => {
      const devices = await owner.listMyDevices();
      assert.ok(devices.length >= 1);
      assert.ok(devices.some((d) => d.device_id === owner.deviceId));
      return `devices=${devices.length}`;
    });

    await step("5d. setReachability()", async () => {
      const res = await member.setReachability("friends_only");
      assert.equal(res.inbound_reachability, "friends_only");
      return `tier=${res.inbound_reachability}`;
    });

    await step("5e. createContactCard()", async () => {
      const card = await member.createContactCard({ label: "E2E Card", maxUses: 5, expiresInHours: 24 });
      assert.ok(card.id);
      return `card_id=${card.id}`;
    });

    await step("5f. getNotificationPreferences() -> updateNotificationPreferences()", async () => {
      const prefs = await member.getNotificationPreferences();
      assert.equal(typeof prefs.push_enabled, "boolean");
      const updated = await member.updateNotificationPreferences({
        pushEnabled: !prefs.push_enabled,
        quietHoursEnabled: true,
        quietHoursStartMin: 1380,
        quietHoursEndMin: 420,
      });
      assert.equal(updated.push_enabled, !prefs.push_enabled);
      return `push_enabled=${updated.push_enabled}`;
    });

    await step("5g. registerKeeper() / getKeeperStatus()", async () => {
      const reg = await member.registerKeeper({ quota_bytes: 1_073_741_824 });
      assert.equal(reg.registered, true);
      const st = await member.getKeeperStatus();
      assert.equal(st.registered, true);
      return `quota_bytes=${st.quota_bytes}`;
    });

    await step("5h. setAccountEmail() -> deleteAccountEmail() (204)", async () => {
      const ch = await member.loginChallenge("member_e2e");
      const kdf = ch.kdf_params_json ?? {};
      const pwKeys = await cryptoProvider.derivePasswordKeys(
        Buffer.from("MemberStrongPassword!123", "utf8"),
        Buffer.from(ch.auth_salt, "base64"),
        {
          memoryKib: Number(kdf.memory_kib ?? 65536),
          timeCost: Number(kdf.time_cost ?? 3),
          parallelism: Number(kdf.parallelism ?? 4),
        },
      );
      const authSecretB64 = Buffer.from(pwKeys.authSecret).toString("base64");
      const setRes = await member.setAccountEmail({
        email: "member-e2e@example.org",
        auth_secret_b64: authSecretB64,
      });
      assert.equal(Boolean(setRes.email_configured), true);
      const delRes = await member.deleteAccountEmail({
        auth_secret_b64: authSecretB64,
      });
      assert.equal(delRes, undefined, "deleteAccountEmail returns 204 No Content");
      const mfaSt = await member.getMfaStatus();
      assert.equal(Boolean(mfaSt.email_configured), false);
      return "email set then removed (204)";
    });

    await step("5i. 24-word recovery E2E round-trip (register w/ recoverySalt -> challenge -> complete -> login)", async () => {
      const recInvite = await owner.createInvite({ grants_role: "member", max_uses: 1, expires_in_hours: 24 });
      const recClient = new CampfirePortableClient(baseUrl, { cryptoProvider });
      await recClient.getInfo(true);
      const explicitSalt = nodeCrypto.randomBytes(16);
      const recWords = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
      const regRes = await recClient.register({
        username: "recover_e2e",
        displayName: "Recover E2E",
        password: "OldStrongPassword!123",
        recoveryKey: recWords,
        recoverySalt: explicitSalt,
        inviteCode: recInvite.code,
        deviceLabel: "Recover E2E Device",
      });
      assert.equal(regRes.user.username, "recover_e2e");

      const lc = await recClient.loginChallenge("recover_e2e");
      const saltToUse = lc.recovery_salt ? Buffer.from(lc.recovery_salt, "base64") : explicitSalt;
      assert.equal(saltToUse.toString("base64"), explicitSalt.toString("base64"), "server recovery_salt matches registered salt");

      const recKeys = await cryptoProvider.deriveRecoveryKeys(
        Buffer.from(recWords, "utf8"),
        saltToUse,
      );
      const rc = await recClient.recoveryChallenge({
        username: "recover_e2e",
        recovery_auth_secret_b64: Buffer.from(recKeys.recoveryAuthSecret).toString("base64"),
      });
      const kdf = rc.kdf_params_json ?? {};
      const unwrapKeys = await cryptoProvider.deriveRecoveryKeys(
        Buffer.from(recWords, "utf8"),
        saltToUse,
        {
          memoryKib: Number(kdf.memory_kib ?? 65536),
          timeCost: Number(kdf.time_cost ?? 3),
          parallelism: Number(kdf.parallelism ?? 4),
        },
      );
      const vaultPlain = await cryptoProvider.unwrapVault(
        unwrapKeys.recoveryVaultKey,
        Buffer.from(rc.recovery_wrapped_vault, "base64"),
        Buffer.from("campfire-vault-wrap-v1|recovery", "utf8"),
      );
      const newAuthSalt = await cryptoProvider.randomBytes(16);
      const newKdf = { alg: "argon2id", memory_kib: 65536, parallelism: 4, time_cost: 3 };
      const newPwKeys = await cryptoProvider.derivePasswordKeys(
        Buffer.from("NewStrongPassword!456", "utf8"),
        newAuthSalt,
        { memoryKib: newKdf.memory_kib, timeCost: newKdf.time_cost, parallelism: newKdf.parallelism },
      );
      const newWrappedVault = await cryptoProvider.wrapVault(
        newPwKeys.vaultKey,
        vaultPlain,
        Buffer.from("campfire-vault-wrap-v1|password", "utf8"),
      );
      const newAuthSaltB64 = Buffer.from(newAuthSalt).toString("base64");
      const newAuthSecretB64 = Buffer.from(newPwKeys.authSecret).toString("base64");
      const vaultSha384Hex = Buffer.from(await cryptoProvider.sha384(newWrappedVault)).toString("hex");
      const canonicalKdfJson = JSON.stringify({
        memory_kib: newKdf.memory_kib,
        parallelism: newKdf.parallelism,
        time_cost: newKdf.time_cost,
      });
      const resetMsg = Buffer.from(
        `${rc.challenge_id}|${rc.challenge_nonce_b64}|${newAuthSaltB64}|${newAuthSecretB64}|${vaultSha384Hex}|${canonicalKdfJson}`,
        "utf8",
      );
      const sig = await cryptoProvider.hybridSign(
        recClient.sigKeypair.privateKey,
        Buffer.from("campfire-recovery-reset-v2|", "utf8"),
        resetMsg,
      );
      const done = await recClient.recoveryComplete({
        challenge_id: rc.challenge_id,
        device_id: recClient.deviceId,
        new_auth_salt_b64: newAuthSaltB64,
        new_auth_secret_b64: newAuthSecretB64,
        new_password_wrapped_vault: Buffer.from(newWrappedVault).toString("base64"),
        kdf_params_json: newKdf,
        signature_b64: Buffer.from(sig).toString("base64"),
      });
      assert.equal(done.sessions_revoked, true);

      const reloginClient = new CampfirePortableClient(baseUrl, { cryptoProvider });
      await reloginClient.getInfo(true);
      const loginRes = await reloginClient.login({
        username: "recover_e2e",
        password: "NewStrongPassword!456",
        registerDeviceIfNew: true,
        deviceLabel: "Recover E2E Relogin",
      });
      assert.equal(loginRes.user.username, "recover_e2e");
      return `vault_v=${done.vault_version}, relogin=ok`;
    });

    // 6. Admin Panel
    await step("6a. listAdminUsers()", async () => {
      const res = await owner.listAdminUsers();
      assert.ok(res.users.length >= 2);
      return `users=${res.users.length}`;
    });

    await step("6b. createInvite() / listInvites()", async () => {
      const inv = await owner.createInvite({ grants_role: "member", max_uses: 1 });
      const list = await owner.listInvites();
      assert.ok(list.some((i) => i.id === inv.id));
      return `invites=${list.length}`;
    });

    await step("6c. provisionUser()", async () => {
      const prov = await owner.provisionUser({
        username: "provisioned_e2e",
        display_name: "Provisioned User",
        role: "member",
        expires_in_hours: 24,
      });
      assert.ok(prov.claim_token && typeof prov.claim_token === "string", "expected claim_token");
      assert.ok(prov.user?.id, "expected provisioned user.id");
      return `user_id=${prov.user.id}, claim_token=ok`;
    });

    await step("6d. getAdminSettings()", async () => {
      const s = await owner.getAdminSettings();
      assert.ok(s && typeof s === "object");
      return `keys=${Object.keys(s).length}`;
    });

    await step("6e. getAdminHealth()", async () => {
      const h = await owner.getAdminHealth();
      assert.ok(h && typeof h === "object");
      return `status=${h.status ?? "ok"}`;
    });

    await step("6f. listAuditLogs()", async () => {
      const logs = await owner.listAuditLogs({ limit: 20 });
      assert.ok(Array.isArray(logs.logs), "expected logs.logs array");
      assert.ok(logs.logs.length >= 1, "expected at least 1 audit log entry");
      return `entries=${logs.logs.length}`;
    });

    await step("6g. createBot() / listBots() + createAiAgent(passive)", async () => {
      const bot = await owner.createBot({
        username: "e2e_bot",
        display_name: "E2E Bot",
        token_label: "e2e-token",
      });
      assert.ok(bot.bot?.id || bot.id);
      const bots = await owner.listBots();
      assert.ok(Array.isArray(bots) && bots.length >= 1);

      await owner.updateAdminSettings({ ai_agents_enabled: true });
      const agent = await owner.createAiAgent({
        username: "e2e_ai_helper",
        display_name: "E2E AI Helper",
        provider_kind: "openai_compat",
        model_name: "gpt-4o-mini",
        invocation_mode: "passive",
        daily_token_cap: 50000,
        enabled: false,
      });
      assert.ok(agent.agent?.bot_user_id || agent.bot_user_id || agent.token);
      return `bots=${bots.length}, ai_mode=passive`;
    });

    await step("6h. getAdminFederationSettings() -> update(local_only)", async () => {
      const s = await owner.getAdminFederationSettings();
      assert.ok(s && typeof s === "object");
      const updated = await owner.updateAdminFederationSettings({
        federation_enabled: Boolean(s.federation_enabled),
        dm_federation_policy: "local_only",
      });
      assert.equal(updated.dm_federation_policy, "local_only");
      return `federation_enabled=${updated.federation_enabled}, dm_policy=${updated.dm_federation_policy}`;
    });

    await step("6i. getAdminDiscoverySettings()", async () => {
      const s = await owner.getAdminDiscoverySettings();
      assert.ok(s && typeof s === "object");
      return `keys=${Object.keys(s).length}`;
    });

    await step("6j. getCommunityRoot()", async () => {
      const root = await owner.getCommunityRoot();
      assert.ok(root && typeof root === "object");
      return `keys=${Object.keys(root).length}`;
    });

    await step("6k. listCustomRooms()", async () => {
      const rooms = await owner.listCustomRooms();
      assert.ok(Array.isArray(rooms));
      return `rooms=${rooms.length}`;
    });

    await step("6l. listJukeboxTracks()", async () => {
      const tracks = await owner.listJukeboxTracks();
      assert.ok(Array.isArray(tracks));
      return `tracks=${tracks.length}`;
    });

    // 7. Zero-plaintext DB assertion (raw bytes of SQLite DB + -wal if present)
    await step("7. Zero-plaintext DB assertion (SQLite + WAL)", async () => {
      const buffers = [fs.readFileSync(dbPath)];
      const walPath = `${dbPath}-wal`;
      if (fs.existsSync(walPath)) {
        buffers.push(fs.readFileSync(walPath));
      }
      const raw = Buffer.concat(buffers);
      const secrets = [
        ["message", SECRET_MESSAGE_TEXT],
        ["edited_message", SECRET_EDITED_TEXT],
        ["deleted_message", "CAMPFIRE_E2EE_DELETE_ME_112233"],
        ["poll_question", SECRET_POLL_QUESTION],
        ["poll_opt_1", SECRET_POLL_OPT_1],
        ["poll_opt_2", SECRET_POLL_OPT_2],
        ["reaction_emoji", SECRET_REACTION_EMOJI],
        ["trace_note", SECRET_TRACE_NOTE],
        ["spark_note", SECRET_SPARK_NOTE],
      ];
      for (const [label, secret] of secrets) {
        assert.equal(
          raw.includes(Buffer.from(secret, "utf8")),
          false,
          `PLAINTEXT LEAK DETECTED for ${label} in SQLite DB/WAL!`,
        );
      }
      return `scanned ${raw.length} bytes across ${buffers.length} file(s), 0 leaks`;
    });
  } finally {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
          resolve();
        }, 3000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nSummary: ${results.length - failures.length}/${results.length} passed.`);
  if (failures.length > 0) {
    console.error("\nFailures:");
    for (const f of failures) {
      console.error(`  - ${f.name}: ${f.msg}`);
    }
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error("FATAL:", formatError(err));
  process.exitCode = 1;
});
