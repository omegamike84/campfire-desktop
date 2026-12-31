# Campfire Desktop — Cross-Platform Build & Packaging Guide

`campfire-desktop` implements Campfire's Hybrid PQ cryptography in **pure Rust** (`fips203` / `fips204`, `x25519-dalek`, `ed25519-dalek`, `aes-gcm`, `argon2` via `campfire-tauri-core`), uses pure-Rust PQ TLS (`rustls` with `aws_lc_rs` + `prefer-post-quantum`) and bundled SQLite (`rusqlite/bundled`, single `desktop.db` vault), and ships as a native Tauri v2 desktop binary serving both full 3-pane **Desktop Mode** and toggleable compact **Pager Mode** (`--pager` flag / `Ctrl+Shift+P`). The standalone `campfire-pager` package is retired and superseded by `campfire-desktop`. End users require **zero `liboqs`, OpenSSL 3.5+, Godot, Python, or Node.js runtime dependencies**.

## Workspace Layout Prerequisite (All Platforms)

`campfire-desktop` links both `@campfire/sdk` (`"file:../campfire-sdk/ts"` in `package.json`) and `campfire-tauri-core` (`"../../campfire-sdk/rust/campfire-tauri-core"` in `src-tauri/Cargo.toml`) from a sibling checkout. Ensure `campfire-sdk` is cloned next to `campfire-desktop` before building:

```text
parent-dir/
├── campfire-sdk/
└── campfire-desktop/
```

## 1. Arch Linux (`PKGBUILD`)

### Runtime / Build Dependencies
```bash
sudo pacman -S --needed base-devel webkit2gtk-4.1 libayatana-appindicator librsvg libsecret openssl alsa-lib gtk3 cmake pkgconf nodejs npm rust
```

### Build & Install
```bash
# Direct release build
npm ci
npm run build
cd src-tauri && cargo build --release --locked --features tauri/custom-protocol

# Or via PKGBUILD
cd packaging/arch && makepkg -si
```

### Checksum Pinning (`update-checksums.sh`)
`packaging/arch/PKGBUILD` pins the SHA-256 checksum of `campfire-desktop.desktop` in `sha256sums=()` so local `makepkg` builds strictly verify the packaged desktop entry.

```bash
# Refresh the local campfire-desktop.desktop SHA-256 in PKGBUILD
cd packaging/arch && ./update-checksums.sh

# When publishing a tagged release (e.g., to AUR), fetch the GitHub release
# tarball, switch source=() to include it, and pin both SHA-256 checksums:
cd packaging/arch && ./update-checksums.sh --tag v0.1.0
```
*(`--release` is accepted as an alias for `--tag`.)*

The Arch package installs:
- `/usr/bin/campfire-desktop`
- `/usr/share/applications/campfire-desktop.desktop`
- `/usr/share/icons/hicolor/256x256/apps/campfire-desktop.png`
- `/usr/share/licenses/campfire-desktop/LICENSE`
- `/usr/share/licenses/campfire-desktop/THIRD_PARTY_NOTICES.md`

*(Optional: install `patchelf` if generating AppImages on Arch.)*

## 2. Debian / Ubuntu (`.deb`, `AppImage`)

### Build Dependencies
```bash
sudo apt update
sudo apt install -y build-essential libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
  librsvg2-dev libssl-dev libsecret-1-dev libasound2-dev cmake pkg-config curl file
```

### Bundle
```bash
npm ci
npx tauri build --bundles deb,appimage
```
Outputs appear under `src-tauri/target/release/bundle/deb/` and `bundle/appimage/`.

## 3. Red Hat / Fedora (`.rpm`, `AppImage`)

### Build Dependencies
```bash
sudo dnf install -y gcc-c++ webkit2gtk4.1-devel libayatana-appindicator-gtk3-devel \
  librsvg2-devel openssl-devel libsecret-devel alsa-lib-devel cmake pkgconf-pkg-config rpm-build
```

### Bundle
```bash
npm ci
npx tauri build --bundles rpm,appimage
```
Outputs appear under `src-tauri/target/release/bundle/rpm/` and `bundle/appimage/`.

## 4. Windows 10 / 11 (`.nsis`, `.msi`)

### Prerequisites
- Visual Studio Build Tools 2022 ("Desktop development with C++")
- Rust MSVC toolchain (`rustup default stable-x86_64-pc-windows-msvc`)
- Node.js 24+ (build time only)
- WebView2 Runtime (preinstalled on Windows 11; bootstrapped automatically by Tauri NSIS/WiX installers on Windows 10)

### Bundle
```powershell
npm ci
npx tauri build --bundles nsis,msi
```
Outputs appear under `src-tauri/target/release/bundle/nsis/` and `bundle/msi/`.

## 5. macOS — Apple Silicon & Intel (`.app`, `.dmg`)

### Prerequisites
- Xcode Command Line Tools (`xcode-select --install`)
- Rust toolchain + Node.js 24+ (build time only)

### Bundle
```bash
npm ci
npx tauri build --bundles app,dmg
```
Outputs appear under `src-tauri/target/release/bundle/macos/` and `bundle/dmg/`.
For public distribution outside local development, configure Apple Developer signing & notarization via `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, and `APPLE_PASSWORD` environment variables.
