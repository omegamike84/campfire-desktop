# Campfire Desktop (`campfire-desktop`)

Open-source (`Apache-2.0`), full 3-pane multi-account native desktop client for **Campfire**. Built with **Tauri v2**, **Preact**, **Pure-Rust Post-Quantum Cryptography (`campfire-tauri-core`)**, and **`@campfire/sdk/browser`**.

- **Current Milestone:** Phase 30 Complete (Unified Desktop + Toggleable Pager Mode, Single `desktop.db` Vault, Enriched Scoped Pop-Outs, and `campfire-pager` Retirement)
- **Protocol:** `campfire-server/PROTOCOL.md` v0.25
- **PQC Suite:** `mlkem768-mldsa65-aes256gcm-v1`

End users require zero `liboqs`, OpenSSL 3.5+, Godot, Python, or Node.js runtime dependencies.

---

## Key Features

- **Pure-Rust PQ Crypto and TLS (`campfire-tauri-core`):** Implements `X25519 + ML-KEM-768` (`fips203`), `Ed25519 + ML-DSA-65` (`fips204`), `AES-256-GCM`, and `Argon2id` in pure Rust. Uses `rustls` with `aws_lc_rs` and `prefer-post-quantum` TLS 1.3.
- **Opaque Key Handles (V2 Security Boundary):** Stores private keys only in Rust memory (`KeyHandleRegistry` / `CFKHv1` opaque handles). The WebView JavaScript layer never receives raw private key bytes.
- **Zero-RAM Disk-Streamed Transfers:** Picks, hashes (`fs_hash_approved_file_sha384`), reads (`fs_read_approved_chunk`), uploads (`pickFileForUpload` -> `sendFileDirectFromToken`), and downloads encrypted attachments straight from disk through `fs_stream` without loading large files into RAM.
- **Multi-Account Encrypted Vault:** Seals account credentials in bundled SQLite (`rusqlite/bundled`) and the OS keychain (`libsecret`, Windows Credential Manager, or macOS Keychain).
- **Full 3-Pane Messaging, Pager Mode, and Media:** Supports multi-server rails, a 1-click toggleable **Pager Mode** (`Ctrl+Shift+P` / `Cmd+Shift+P`, system tray toggle, or `--pager` startup flag) that shrinks the main window to a compact buddy list (`min 360×480`, default `400×640`) with zero dropped WebSockets or calls, virtualized feeds, enriched Rust-scoped pop-out chat windows (calls, replies, edits, deletes, custom emojis, encrypted attachments, and P2P transfers), Hearth Sparks, Traces, Booths, Tabletop OS `.cfcart` cartridges, LiveKit SFrame voice/video, and screen sharing.
- **Unified Single Vault (`desktop.db`):** Consolidates the retired standalone `campfire-pager` into `campfire-desktop` so users maintain a single `desktop.db` vault, `device_id`, and `PQXDH + SPQR` ratchet store across both Desktop and Pager views.
- **Post-Quantum DMs and Privacy:** Supports two-sided `PQXDH + SPQR` 1:1 ratchets, `PQ-TreeKEM v2` group channels, Deniable DMs, Delete-on-Delivery, Reachability policies, and PQ Contact Cards.
- **Constellation Hubs and Relayed Calls:** Includes an Owner/Admin Federation and Multi-Nexus Constellation UI (up to 5 hubs) and supports zero-IP-disclosure relayed 1:1 federated calls with TURN-only `rtcConfig`.
- **Verified Auto-Updater:** Downloads release archives in Rust and verifies SHA-256 checksums and Hybrid PQ signatures (`updater_download_and_verify_release`) before installation.
- **9 Built-In Themes + System (Auto):** Matches `campfire-client` and `campfire-web` semantic tokens (including compact **Pager Dark** / **Pager Light** themes) with custom theme JSON import and export.

---

## Prerequisites (Building From Source)

- **Node.js:** `24.0+` and `npm`
- **Rust:** Stable toolchain (`rustup`, `cargo`, `rustc`)
- **System build libraries:** Platform WebView2 / WebKit2GTK, `cmake`, `pkg-config`, and keyring libraries. Read [`PACKAGING.md`](./PACKAGING.md) for exact Linux (`Arch`, `Debian/Ubuntu`, `Fedora`), Windows, and macOS dependency commands.
- **Sibling `campfire-sdk` checkout:** `campfire-desktop` links `@campfire/sdk` (`file:../campfire-sdk/ts`) and `campfire-tauri-core` (`../../campfire-sdk/rust/campfire-tauri-core`).

Place both repositories in the same parent folder:

```text
parent-dir/
├── campfire-sdk/
└── campfire-desktop/
```

---

## Clone the Repository

1. Clone `campfire-sdk` (`main` for releases, or `dev` for active development):

```bash
git clone --branch main https://github.com/omegamike84/campfire-sdk.git
```

2. Clone `campfire-desktop` next to `campfire-sdk`:

```bash
git clone --branch main https://github.com/omegamike84/campfire-desktop.git
cd campfire-desktop
```

To use a specific release tag instead of `main`, run `git checkout <release-tag>` in both repositories.

---

## Install and Compile

### 1. Install Dependencies and Build the Frontend

```bash
npm ci
npm run build
```

### 2. Run Verification Tests

Run both the TypeScript unit tests and the Rust backend tests:

```bash
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

### 3. Run in Development Mode

```bash
npm run tauri dev
```

To launch directly in compact buddy-list **Pager Mode**:

```bash
campfire-desktop --pager
```

Run the automated startup smoke check:

```bash
npm run smoke
```

### 4. Compile a Release Binary or Installer

Build a native release binary with embedded assets:

```bash
npm run build
cd src-tauri && cargo build --release --locked --features tauri/custom-protocol
cd ..
```

Or build platform installer bundles (`.deb`, `.rpm`, `AppImage`, `.msi`, `.exe`, `.dmg`):

```bash
npx tauri build
```

On Arch Linux, you can build and install with `PKGBUILD`:

```bash
cd packaging/arch && makepkg -si
```

Read [`PACKAGING.md`](./PACKAGING.md) for per-OS bundle flags, signing, and Arch checksum pinning.

---

## Upgrade After a Release

### Upgrade Using the In-App Updater or Pre-Built Release

1. Open **Settings → Updates** and select **Download & Verify Update**.
2. Confirm that SHA-256 and PQ signature verification succeed.
3. Close Campfire Desktop and install the verified release package (or replace the AppImage / `.app` bundle).
4. Start Campfire Desktop. Local encrypted vaults and settings remain intact.

### Upgrade From Source

1. Close Campfire Desktop.
2. Fetch and pull the latest `main` branch (or check out a release tag) in both `campfire-sdk` and `campfire-desktop`:

```bash
git -C ../campfire-sdk fetch origin && git -C ../campfire-sdk checkout main && git -C ../campfire-sdk pull --ff-only origin main
git fetch origin && git checkout main && git pull --ff-only origin main
```

3. Reinstall dependencies, rebuild, and run tests:

```bash
npm ci
npm run build
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

4. Rebuild your release binary or installer (`npx tauri build` or `cd packaging/arch && makepkg -si`).

---

## License

Apache License 2.0 — see [`LICENSE`](./LICENSE) and [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).
