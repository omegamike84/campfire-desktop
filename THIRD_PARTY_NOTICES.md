# Third-Party Notices

`campfire-desktop` is licensed under the **Apache License, Version 2.0** (see [LICENSE](LICENSE)). This file documents the principal third-party Rust crates, JavaScript packages, and bundled media assets incorporated into or linked by `campfire-desktop`.

## Rust Crates (Direct & Shared `campfire-tauri-core` Dependencies)

| Crate | Version | License | Upstream |
| --- | --- | --- | --- |
| `tauri` | 2.13.1 | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/tauri |
| `fips203` | 0.4.3 | `MIT OR Apache-2.0` | https://github.com/integritychain/fips203 |
| `fips204` | 0.4.6 | `MIT OR Apache-2.0` | https://github.com/integritychain/fips204 |
| `x25519-dalek` | 2.0.1 | `BSD-3-Clause` | https://github.com/dalek-cryptography/curve25519-dalek/tree/main/x25519-dalek |
| `ed25519-dalek` | 2.2.0 | `BSD-3-Clause` | https://github.com/dalek-cryptography/curve25519-dalek/tree/main/ed25519-dalek |
| `aes-gcm` | 0.10.3 | `Apache-2.0 OR MIT` | https://github.com/RustCrypto/AEADs |
| `argon2` | 0.5.3 | `MIT OR Apache-2.0` | https://github.com/RustCrypto/password-hashes/tree/master/argon2 |
| `rustls` | 0.23.49 | `Apache-2.0 OR ISC OR MIT` | https://github.com/rustls/rustls |
| `rusqlite` | 0.32.1 | `MIT` | https://github.com/rusqlite/rusqlite |
| `keyring` | 3.6.3 | `MIT OR Apache-2.0` | https://github.com/hwchen/keyring-rs |
| `zbus` (Linux) | 5.19.0 | `MIT` | https://github.com/z-galaxy/zbus |
| `x11-dl` (Linux) | 2.21.0 | `MIT` | https://github.com/AltF02/x11-rs |
| `windows-sys` (Windows) | 0.59.0 | `MIT OR Apache-2.0` | https://github.com/microsoft/windows-rs |
| `core-graphics` (macOS) | 0.25.0 | `MIT OR Apache-2.0` | https://github.com/servo/core-foundation-rs |

## JavaScript / TypeScript Packages

| Package | Version | License | Upstream |
| --- | --- | --- | --- |
| `preact` | 10.29.8 | `MIT` | https://github.com/preactjs/preact |
| `livekit-client` | 2.26.3 | `Apache-2.0` | https://github.com/livekit/client-sdk-js |
| `@campfire/sdk` | 0.1.0 | `Apache-2.0` | https://github.com/omegamike84/campfire-sdk |

## Notice for Dual-Licensed and Apache-2.0 Components

For components dual-licensed under `Apache-2.0 OR MIT` (or `Apache-2.0 OR ISC OR MIT`), `campfire-desktop` elects the **Apache-2.0** license where applicable. Full Apache-2.0 license text is included in [LICENSE](LICENSE).

## Bundled Audio Assets

### Kenney Interface Sounds (CC0 1.0 Universal)
The bundled notification cues in `public/sounds/` (`buddy_online.ogg`, `buddy_offline.ogg`, `message.ogg`, `ring.ogg`) originate from Kenney's *Interface Sounds* pack (`https://kenney.nl/assets/interface-sounds`), dedicated to the public domain under CC0 1.0 Universal.
