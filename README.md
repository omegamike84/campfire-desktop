# Campfire Desktop

Full-featured, lightweight, non-campfire 3-pane desktop client for Campfire built on **Tauri v2**, **Preact + Vite + TypeScript**, **pure-Rust post-quantum crypto** (`campfire-tauri-core`), and **`@campfire/sdk`**.

## License

Apache-2.0 — see [LICENSE](LICENSE).

## Features (Phase 17 Wave 2)

- **3-Pane Two-Tone Layout**: Far-left Server Rail (with consolidated Home Friends/DMs), collapsible Channel Sidebar, virtualized Chat View (`<= 60` DOM rows), and collapsible Inspector Drawer (Members, Traces, Encrypted Search).
- **13-Token JSON Theme System**: Full parity with Campfire's 13 semantic tokens (`bg_base`, `bg_surface`, `bg_elevated`, `border`, `text_primary`, `text_muted`, `accent`, `accent_hover`, `success`, `warning`, `danger`, `mention_bg`, `code_bg`), all 9 built-in presets (`campfire_dark`, `light`, `terminal`, `darcula`, `hacker`, `tango_dark`, `tango_light`, `pager_dark`, `pager_light`), live `system` auto-follow, custom JSON validation/import/export, and `0.9x–1.5x` UI scale.
- **Post-Quantum E2EE**: Pure-Rust ML-KEM/ML-DSA/hybrid TLS 1.3 via `campfire-tauri-core`, PQ-TreeKEM v2 group channels, PQXDH + SPQR 1:1 DM ratchets, default-on `deniable_dm_v1`, Delete-on-Delivery (`After delivery`), Disappearing Mode, and zero-Base64 streaming attachment encryption.
- **Rich Collaboration**: Polls, Reactions, Channel Traces (notes, images, audio postcards), Hearth Sparks & Campfire Lit status, Slash Command autocomplete, direct P2P `campfire-p2p-file-v1` file transfers, and client-side Discord/Matrix archive importer.
- **Security**: Zero `innerHTML`, strict CSP, `main`-only mic/camera and privileged tray/window IPC guards, quiet-E2EE unified trust badges, and Safety Fingerprint TOFU verification.

## Development

```bash
npm test
npm run build
cargo test --offline --manifest-path src-tauri/Cargo.toml
npm run tauri dev
```
