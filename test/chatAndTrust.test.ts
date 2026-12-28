import assert from "node:assert/strict";
import test from "node:test";
import { isSafeHttpUrl, parseChatMessage, sanitizeUntrustedText, wrapSelection } from "../src/utils/chatFormat.ts";
import {
  ARCHIVED_LABEL,
  BRIDGE_ACTIVE_LABEL,
  CONTACT_VERIFIED_LABEL,
  VERIFY_FAILED_LABEL,
  filterSlashCommands,
  getHeaderTrustBadge,
  getMessageTrustBadges,
} from "../src/utils/trustBadges.ts";

test("chatFormat parses bold, italic, underline, code blocks, links, emoji, and strips unsafe chars", () => {
  const dirty = "hi\u0007\u202E\u200B **bold** *italic* __under__ `code` :campfire: https://example.com javascript:alert(1)";
  const clean = sanitizeUntrustedText(dirty);
  assert.equal(clean.includes("\u0007"), false);
  assert.equal(clean.includes("\u202E"), false);
  assert.equal(clean.includes("\u200B"), false);

  const nodes = parseChatMessage(dirty);
  assert.ok(nodes.some((n) => n.type === "bold"));
  assert.ok(nodes.some((n) => n.type === "italic"));
  assert.ok(nodes.some((n) => n.type === "underline"));
  assert.ok(nodes.some((n) => n.type === "code" && n.text === "code"));
  assert.ok(nodes.some((n) => n.type === "emoji" && n.shortcode === "campfire"));
  assert.ok(nodes.some((n) => n.type === "link" && n.href === "https://example.com/"));
  assert.equal(nodes.some((n) => n.type === "link" && n.href.startsWith("javascript:")), false);

  assert.equal(isSafeHttpUrl("data:text/html,<script>"), null);
  assert.equal(isSafeHttpUrl("https://campfire.example/chat"), "https://campfire.example/chat");

  const fenced = parseChatMessage("```ts\nconst x = 1;\n```");
  assert.equal(fenced.length, 1);
  assert.equal(fenced[0].type, "code_block");
  if (fenced[0].type === "code_block") {
    assert.equal(fenced[0].lang, "ts");
    assert.equal(fenced[0].text, "const x = 1;");
  }

  const wrapped = wrapSelection("hello world", 6, 11, "__");
  assert.equal(wrapped.value, "hello __world__");
});

test("quiet-E2EE unified trust badge semantics", () => {
  // Normal verified message produces NO badge clutter.
  assert.deepEqual(getMessageTrustBadges({ verified: true }), []);

  // Verify failure, bridge crossing, and archived origins surface exact labels.
  const warn = getMessageTrustBadges({ verified: false, verifyFailed: true, bridgeActive: true, archived: true });
  assert.deepEqual(warn.map((b) => b.label), [
    VERIFY_FAILED_LABEL,
    BRIDGE_ACTIVE_LABEL,
    ARCHIVED_LABEL,
  ]);

  // Header shows contact verified only when verified, or bridge warning when active.
  assert.equal(getHeaderTrustBadge({}), null);
  assert.equal(getHeaderTrustBadge({ contactVerified: true })?.label, CONTACT_VERIFIED_LABEL);
  assert.equal(getHeaderTrustBadge({ bridgeActive: true, contactVerified: true })?.label, BRIDGE_ACTIVE_LABEL);
});

test("slash command autocomplete filters strictly on leading slash token", () => {
  const cmds = [
    { name: "poll", description: "Create a poll" },
    { name: "ping", description: "Check latency" },
    { name: "roll", description: "Roll dice" },
  ];
  assert.deepEqual(filterSlashCommands("hello", cmds), []);
  assert.deepEqual(filterSlashCommands("/p", cmds).map((c) => c.name), ["poll", "ping"]);
  assert.deepEqual(filterSlashCommands("/dice", cmds).map((c) => c.name), ["roll"]);
  assert.deepEqual(filterSlashCommands("/poll arg1", cmds), []);
});
