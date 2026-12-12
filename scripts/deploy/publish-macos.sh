#!/usr/bin/env bash
# Build Teenva Coder on this Mac, then copy the .dmg to the download server.
#
# Usage:
#   ./scripts/deploy/publish-macos.sh
#
# The script asks for:
#   1) SSH username
#   2) Server IP or host
#   3) SSH password
#
# Optional environment (skips the matching prompt when set):
#   TEENVA_DEPLOY_USER, TEENVA_DEPLOY_HOST, TEENVA_DEPLOY_PASSWORD
#   TEENVA_DEPLOY_PORT   default: 22
#   TEENVA_DEPLOY_DIR    default: /ai-storage/downloads/teenva-coder
#   TEENVA_ARCH          arm64 or x64 (default: this Mac's CPU)
#   TEENVA_SKIP_INSTALL  set to 1 to skip pnpm install
#   TEENVA_SKIP_BUILD    set to 1 to upload an existing .dmg only
#   TEENVA_DMG_PATH      path to an existing .dmg when TEENVA_SKIP_BUILD=1
#
# Uses password login only (no SSH key). Prefers `sshpass` when installed
# (`brew install hudochenkov/sshpass/sshpass`); otherwise uses SSH_ASKPASS.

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

DEPLOY_PORT="${TEENVA_DEPLOY_PORT:-22}"
DEPLOY_DIR="${TEENVA_DEPLOY_DIR:-/ai-storage/downloads/teenva-coder}"
ASKPASS_FILE=""
PASS_FILE=""

cleanup() {
	if [[ -n "${ASKPASS_FILE}" && -f "${ASKPASS_FILE}" ]]; then
		rm -f "${ASKPASS_FILE}"
	fi
	if [[ -n "${PASS_FILE}" && -f "${PASS_FILE}" ]]; then
		rm -f "${PASS_FILE}"
	fi
	unset DEPLOY_PASSWORD SSHPASS TEENVA_SSH_PASSWORD 2>/dev/null || true
}
trap cleanup EXIT

prompt_deploy_login() {
	if [[ -z "${TEENVA_DEPLOY_USER:-}" ]]; then
		read -r -p "SSH username [teenva]: " DEPLOY_USER
		DEPLOY_USER="${DEPLOY_USER:-teenva}"
	else
		DEPLOY_USER="${TEENVA_DEPLOY_USER}"
	fi

	if [[ -z "${TEENVA_DEPLOY_HOST:-}" ]]; then
		read -r -p "Server IP or host: " DEPLOY_HOST
	else
		DEPLOY_HOST="${TEENVA_DEPLOY_HOST}"
	fi
	[[ -n "${DEPLOY_HOST}" ]] || die "server IP or host is required"

	if [[ -z "${TEENVA_DEPLOY_PASSWORD:-}" ]]; then
		read -r -s -p "SSH password: " DEPLOY_PASSWORD
		echo
	else
		DEPLOY_PASSWORD="${TEENVA_DEPLOY_PASSWORD}"
	fi
	[[ -n "${DEPLOY_PASSWORD}" ]] || die "SSH password is required"
}

setup_password_ssh() {
	ssh_opts=(
		-p "${DEPLOY_PORT}"
		-o StrictHostKeyChecking=accept-new
		-o PreferredAuthentications=password
		-o PubkeyAuthentication=no
		-o NumberOfPasswordPrompts=1
		-o IdentitiesOnly=yes
	)
	scp_opts=(
		-P "${DEPLOY_PORT}"
		-o StrictHostKeyChecking=accept-new
		-o PreferredAuthentications=password
		-o PubkeyAuthentication=no
		-o NumberOfPasswordPrompts=1
		-o IdentitiesOnly=yes
	)

	if command -v sshpass >/dev/null 2>&1; then
		export SSHPASS="${DEPLOY_PASSWORD}"
		SSH_PREFIX=(sshpass -e)
		return
	fi

	PASS_FILE="$(mktemp -t teenva-ssh-pass.XXXXXX)"
	ASKPASS_FILE="$(mktemp -t teenva-ssh-askpass.XXXXXX)"
	# Password file keeps special characters out of the askpass script body.
	printf '%s' "${DEPLOY_PASSWORD}" >"${PASS_FILE}"
	chmod 600 "${PASS_FILE}"
	cat >"${ASKPASS_FILE}" <<EOF
#!/bin/sh
cat '${PASS_FILE}'
EOF
	chmod 700 "${ASKPASS_FILE}"
	export SSH_ASKPASS="${ASKPASS_FILE}"
	export SSH_ASKPASS_REQUIRE=force
	export DISPLAY="${DISPLAY:-:0}"
	SSH_PREFIX=()
}

run_ssh() {
	if [[ ${#SSH_PREFIX[@]} -gt 0 ]]; then
		"${SSH_PREFIX[@]}" ssh "${ssh_opts[@]}" "${DEPLOY_USER}@${DEPLOY_HOST}" "$@"
	else
		# No controlling tty so OpenSSH calls SSH_ASKPASS instead of prompting.
		ssh "${ssh_opts[@]}" "${DEPLOY_USER}@${DEPLOY_HOST}" "$@" </dev/null
	fi
}

run_scp() {
	if [[ ${#SSH_PREFIX[@]} -gt 0 ]]; then
		"${SSH_PREFIX[@]}" scp "${scp_opts[@]}" "$@"
	else
		scp "${scp_opts[@]}" "$@" </dev/null
	fi
}

remote() {
	run_ssh "$@"
}

upload() {
	local src="$1"
	local dest_name="$2"
	echo "==> ensuring remote download folder exists"
	remote "mkdir -p '${DEPLOY_DIR}'"
	echo "==> uploading ${dest_name}"
	run_scp "${src}" "${DEPLOY_USER}@${DEPLOY_HOST}:${DEPLOY_DIR}/${dest_name}.partial"
	remote "mv '${DEPLOY_DIR}/${dest_name}.partial' '${DEPLOY_DIR}/${dest_name}'"
	remote "ls -lh '${DEPLOY_DIR}/${dest_name}'"
}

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

need scp
need ssh
need node
need pnpm

echo "Teenva Coder macOS publish"
echo "Enter the SSH login for the download server."
prompt_deploy_login
setup_password_ssh

VERSION="$(node -p "require('./package.json').version")"
REMOTE_NAME="TeenvaCoder-macos-${ARCH}-${VERSION}.dmg"
STAGING_DIR="${REPO_ROOT}/.build/teenva-publish/macos"
APP_DIR="${PARENT_DIR}/VSCode-darwin-${ARCH}"
APP_PATH="${APP_DIR}/Teenva Coder - AI-Powered Coding Tool.app"
LOCAL_DMG="${STAGING_DIR}/${REMOTE_NAME}"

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
export VSCODE_ARCH="${ARCH}"
export VSCODE_QUALITY="${VSCODE_QUALITY:-stable}"
node build/darwin/create-dmg.ts "${PARENT_DIR}" "${STAGING_DIR}"

RAW_DMG="${STAGING_DIR}/VSCode-darwin-${ARCH}.dmg"
[[ -f "${RAW_DMG}" ]] || die "DMG was not created at ${RAW_DMG}"
mv "${RAW_DMG}" "${LOCAL_DMG}"

upload "${LOCAL_DMG}" "${REMOTE_NAME}"
echo "==> done. Open https://ai.teenvaai.in/auth — macOS should be downloadable."
