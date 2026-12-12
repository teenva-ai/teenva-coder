#!/usr/bin/env bash
# Build Teenva Coder on this Mac, then copy the .dmg to the download server.
#
# Usage:
#   export TEENVA_DEPLOY_HOST=192.168.29.137   # or your public SSH host
#   ./scripts/deploy/publish-macos.sh
#
# Optional environment:
#   TEENVA_DEPLOY_USER   default: teenva
#   TEENVA_DEPLOY_PORT   default: 22
#   TEENVA_DEPLOY_DIR    default: /ai-storage/downloads/teenva-coder
#   TEENVA_DEPLOY_KEY    optional path to an SSH private key (-i)
#   TEENVA_ARCH          arm64 or x64 (default: this Mac's CPU)
#   TEENVA_SKIP_INSTALL  set to 1 to skip pnpm install
#   TEENVA_SKIP_BUILD    set to 1 to upload an existing .dmg only
#   TEENVA_DMG_PATH      path to an existing .dmg when TEENVA_SKIP_BUILD=1
#
# The login page at https://ai.teenvaai.in/auth turns the macOS button on
# as soon as a .dmg (or a file with macos/darwin in the name) lands in
# TEENVA_DEPLOY_DIR.

set -euo pipefail

die() {
	echo "error: $*" >&2
	exit 1
}

need() {
	command -v "$1" >/dev/null 2>&1 || die "missing command: $1"
}

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PARENT_DIR="$(cd "${REPO_ROOT}/.." && pwd)"
cd "${REPO_ROOT}"

DEPLOY_HOST="${TEENVA_DEPLOY_HOST:-}"
DEPLOY_USER="${TEENVA_DEPLOY_USER:-teenva}"
DEPLOY_PORT="${TEENVA_DEPLOY_PORT:-22}"
DEPLOY_DIR="${TEENVA_DEPLOY_DIR:-/ai-storage/downloads/teenva-coder}"
DEPLOY_KEY="${TEENVA_DEPLOY_KEY:-}"

case "$(uname -m)" in
	arm64 | aarch64) DEFAULT_ARCH=arm64 ;;
	x86_64 | amd64) DEFAULT_ARCH=x64 ;;
	*) die "unsupported Mac CPU: $(uname -m)" ;;
esac
ARCH="${TEENVA_ARCH:-${DEFAULT_ARCH}}"
case "${ARCH}" in
	arm64 | x64) ;;
	*) die "TEENVA_ARCH must be arm64 or x64 (got ${ARCH})" ;;
esac

[[ "$(uname -s)" == "Darwin" ]] || die "run this script on a Mac"
[[ -n "${DEPLOY_HOST}" ]] || die "set TEENVA_DEPLOY_HOST to the SSH host of the Teenva server"

need scp
need ssh
need node
need pnpm

VERSION="$(node -p "require('./package.json').version")"
REMOTE_NAME="TeenvaCoder-macos-${ARCH}-${VERSION}.dmg"
STAGING_DIR="${REPO_ROOT}/.build/teenva-publish/macos"
APP_DIR="${PARENT_DIR}/VSCode-darwin-${ARCH}"
APP_PATH="${APP_DIR}/Teenva Coder - AI-Powered Coding Tool.app"
LOCAL_DMG="${STAGING_DIR}/${REMOTE_NAME}"

ssh_opts=(-p "${DEPLOY_PORT}" -o StrictHostKeyChecking=accept-new)
scp_opts=(-P "${DEPLOY_PORT}" -o StrictHostKeyChecking=accept-new)
if [[ -n "${DEPLOY_KEY}" ]]; then
	ssh_opts+=(-i "${DEPLOY_KEY}")
	scp_opts+=(-i "${DEPLOY_KEY}")
fi

remote() {
	ssh "${ssh_opts[@]}" "${DEPLOY_USER}@${DEPLOY_HOST}" "$@"
}

upload() {
	local src="$1"
	local dest_name="$2"
	echo "==> ensuring remote download folder exists"
	remote "mkdir -p '${DEPLOY_DIR}'"
	echo "==> uploading ${dest_name}"
	scp "${scp_opts[@]}" "${src}" "${DEPLOY_USER}@${DEPLOY_HOST}:${DEPLOY_DIR}/${dest_name}.partial"
	remote "mv '${DEPLOY_DIR}/${dest_name}.partial' '${DEPLOY_DIR}/${dest_name}'"
	remote "ls -lh '${DEPLOY_DIR}/${dest_name}'"
}

if [[ "${TEENVA_SKIP_BUILD:-0}" == "1" ]]; then
	SRC_DMG="${TEENVA_DMG_PATH:-}"
	[[ -n "${SRC_DMG}" ]] || die "TEENVA_SKIP_BUILD=1 needs TEENVA_DMG_PATH"
	[[ -f "${SRC_DMG}" ]] || die "DMG not found: ${SRC_DMG}"
	upload "${SRC_DMG}" "${REMOTE_NAME}"
	echo "==> done. Open https://ai.teenvaai.in/auth — macOS should be downloadable."
	exit 0
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
[[ "${NODE_MAJOR}" == "24" ]] || die "Node.js 24 is required (see .nvmrc). Current: $(node -v). Run: nvm install && nvm use"

if [[ "${TEENVA_SKIP_INSTALL:-0}" != "1" ]]; then
	echo "==> pnpm install"
	pnpm install
fi

echo "==> building Teenva Coder for darwin-${ARCH}"
pnpm run gulp "vscode-darwin-${ARCH}-min"

[[ -d "${APP_PATH}" ]] || die "build finished but the app is missing: ${APP_PATH}"

mkdir -p "${STAGING_DIR}"
rm -f "${LOCAL_DMG}" "${STAGING_DIR}/VSCode-darwin-${ARCH}.dmg"

echo "==> creating DMG"
# create-dmg.ts needs a quality string so it can find the background art.
export VSCODE_ARCH="${ARCH}"
export VSCODE_QUALITY="${VSCODE_QUALITY:-stable}"
node build/darwin/create-dmg.ts "${PARENT_DIR}" "${STAGING_DIR}"

RAW_DMG="${STAGING_DIR}/VSCode-darwin-${ARCH}.dmg"
[[ -f "${RAW_DMG}" ]] || die "DMG was not created at ${RAW_DMG}"
mv "${RAW_DMG}" "${LOCAL_DMG}"

upload "${LOCAL_DMG}" "${REMOTE_NAME}"
echo "==> done. Open https://ai.teenvaai.in/auth — macOS should be downloadable."
