import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("R6 desktop source registers native Paperclip token path, updater download & hygiene", () => {
  const root = path.resolve(import.meta.dirname, "../src");
  const mainRs = fs.readFileSync(path.resolve(import.meta.dirname, "../src-tauri/src/main.rs"), "utf8");
  for (const cmd of [
    "updater::updater_download_and_verify_release",
    "fs_stream::fs_hash_approved_file_sha384",
    "fs_stream::fs_read_approved_chunk",
    "fs_stream::fs_release_approved_token",
  ]) {
    assert.ok(mainRs.includes(cmd), `Missing command registration: ${cmd}`);
  }

  const aboutSrc = fs.readFileSync(path.join(root, "components/settings/AboutTab.tsx"), "utf8");
  assert.ok(aboutSrc.includes("Download & Verify Update"));
  assert.ok(aboutSrc.includes("downloadAndVerifyRelease"));

  const chatSrc = fs.readFileSync(path.join(root, "components/ChatView.tsx"), "utf8");
  assert.ok(chatSrc.includes("pickFileForUpload(256 * 1024 * 1024)"));

  const p2pSrc = fs.readFileSync(path.join(root, "services/p2pTransfer.ts"), "utf8");
  assert.ok(p2pSrc.includes("sendFileDirectFromToken"));
  assert.ok(p2pSrc.includes("releaseApprovedFileToken"));

  const convSrc = fs.readFileSync(path.join(root, "hooks/useConversationController.ts"), "utf8");
  assert.ok(convSrc.includes("sendFileDirectFromToken"));
  assert.ok(convSrc.includes("releaseApprovedFileToken"));
});

test("R6 desktop hygiene: zero hardcoded #RRGGBB in *.tsx and zero unsafe HTML sinks", () => {
  const srcRoot = path.resolve(import.meta.dirname, "../src");
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = path.join(dir, ent.name);
      return ent.isDirectory() ? walk(full) : [full];
    });
  for (const file of walk(srcRoot)) {
    if (!file.endsWith(".tsx") && !file.endsWith(".ts")) continue;
    const raw = fs.readFileSync(file, "utf8");
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.equal(/dangerouslySetInnerHTML|\binnerHTML\b|\bouterHTML\b/.test(codeOnly), false, file);
    if (file.endsWith(".tsx")) {
      assert.equal(/#[0-9a-fA-F]{6}\b/.test(codeOnly), false, file);
    }
  }
});
