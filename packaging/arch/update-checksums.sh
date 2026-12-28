#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PKGBUILD="${SCRIPT_DIR}/PKGBUILD"
DESKTOP_FILE="${SCRIPT_DIR}/campfire-desktop.desktop"
REPO_URL="https://github.com/omegamike84/campfire-desktop"

usage() {
  cat <<'EOF'
Usage:
  ./update-checksums.sh                  Compute and pin campfire-desktop.desktop SHA-256 in PKGBUILD
  ./update-checksums.sh --tag vX.Y.Z     Fetch tagged release tarball from GitHub and pin both checksums in PKGBUILD
  ./update-checksums.sh --release vX.Y.Z Alias for --tag

Options:
  --tag, --release <tag>  Git tag (e.g., v0.1.0) to fetch and checksum for AUR/release builds
  -h, --help              Show this help message
EOF
}

TAG=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --tag|--release)
      if [[ $# -lt 2 || -z "$2" ]]; then
        echo "error: $1 requires a tag argument (e.g., v0.1.0)" >&2
        exit 1
      fi
      TAG="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "${DESKTOP_FILE}" ]]; then
  echo "error: missing ${DESKTOP_FILE}" >&2
  exit 1
fi
if [[ ! -f "${PKGBUILD}" ]]; then
  echo "error: missing ${PKGBUILD}" >&2
  exit 1
fi

DESKTOP_SHA="$(sha256sum "${DESKTOP_FILE}" | awk '{print $1}')"
echo "campfire-desktop.desktop sha256: ${DESKTOP_SHA}"

if [[ -z "${TAG}" ]]; then
  python3 - "${PKGBUILD}" "${DESKTOP_SHA}" <<'PY'
import re
import sys
from pathlib import Path

pkgbuild_path = Path(sys.argv[1])
desktop_sha = sys.argv[2]
content = pkgbuild_path.read_text(encoding="utf-8")

new_source = 'source=("campfire-desktop.desktop")'
new_sums = f"sha256sums=('{desktop_sha}')"

content, n_src = re.subn(r'^source=\([\s\S]*?\)', new_source, content, count=1, flags=re.MULTILINE)
content, n_sum = re.subn(r'^sha256sums=\([\s\S]*?\)', new_sums, content, count=1, flags=re.MULTILINE)

if n_src != 1 or n_sum != 1:
    raise SystemExit("error: could not locate source=() and sha256sums=() in PKGBUILD")

pkgbuild_path.write_text(content, encoding="utf-8")
PY
  echo "Updated ${PKGBUILD} with local campfire-desktop.desktop checksum."
  exit 0
fi

PKGVER="${TAG#v}"
if [[ "${PKGVER}" == *".."* || ! "${PKGVER}" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z._-]+)?$ ]]; then
  echo "error: invalid semver version/tag '${TAG}'" >&2
  exit 1
fi

TARBALL_URL="${REPO_URL}/archive/refs/tags/${TAG}.tar.gz"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT
TARBALL_FILE="${WORK_DIR}/campfire-desktop-${PKGVER}.tar.gz"

echo "Fetching ${TARBALL_URL} ..."
curl -fsSL -o "${TARBALL_FILE}" "${TARBALL_URL}"
TARBALL_SHA="$(sha256sum "${TARBALL_FILE}" | awk '{print $1}')"
echo "campfire-desktop-${PKGVER}.tar.gz sha256: ${TARBALL_SHA}"

python3 - "${PKGBUILD}" "${PKGVER}" "${TAG}" "${DESKTOP_SHA}" "${TARBALL_SHA}" "${REPO_URL}" <<'PY'
import re
import sys
from pathlib import Path

pkgbuild_path = Path(sys.argv[1])
pkgver, tag, desktop_sha, tarball_sha, repo_url = sys.argv[2:7]
content = pkgbuild_path.read_text(encoding="utf-8")

new_source = (
    'source=(\n'
    f'  "campfire-desktop.desktop"\n'
    f'  "${{pkgname}}-${{pkgver}}.tar.gz::{repo_url}/archive/refs/tags/v${{pkgver}}.tar.gz"\n'
    ')'
)
if tag != f"v{pkgver}":
    new_source = (
        'source=(\n'
        f'  "campfire-desktop.desktop"\n'
        f'  "${{pkgname}}-${{pkgver}}.tar.gz::{repo_url}/archive/refs/tags/{tag}.tar.gz"\n'
        ')'
    )

new_sums = (
    'sha256sums=(\n'
    f"  '{desktop_sha}'\n"
    f"  '{tarball_sha}'\n"
    ')'
)

content, n_ver = re.subn(r'^pkgver=.*$', f'pkgver={pkgver}', content, count=1, flags=re.MULTILINE)
content, n_src = re.subn(r'^source=\([\s\S]*?\)', new_source, content, count=1, flags=re.MULTILINE)
content, n_sum = re.subn(r'^sha256sums=\([\s\S]*?\)', new_sums, content, count=1, flags=re.MULTILINE)

if n_ver != 1 or n_src != 1 or n_sum != 1:
    raise SystemExit("error: could not locate pkgver=, source=(), and sha256sums=() in PKGBUILD")

pkgbuild_path.write_text(content, encoding="utf-8")
PY
echo "Updated ${PKGBUILD} for release ${TAG} (pkgver=${PKGVER}) with pinned checksums."
