#!/usr/bin/env bash
# Build Teenva Coder on Ubuntu/Linux, then copy the .deb to the download server.
#
# Usage:
#   ./scripts/deploy/publish-ubuntu.sh
#
# The script asks for:
#   1) SSH username
#   2) Server IP or host
#   3) SSH password
#
# If the host is localhost / 127.0.0.1, the .deb is copied straight into the
# download folder (no SSH). That is the usual path when you build on this
# Teenva server.
#
# Optional environment (skips the matching prompt when set):
#   TEENVA_DEPLOY_USER, TEENVA_DEPLOY_HOST, TEENVA_DEPLOY_PASSWORD
#   TEENVA_DEPLOY_PORT   default: 22
#   TEENVA_DEPLOY_DIR    default: /ai-storage/downloads/teenva-coder
#   TEENVA_ARCH          x64 or arm64 (default: this machine's CPU)
#   TEENVA_SKIP_INSTALL  set to 1 to skip pnpm install
#   TEENVA_SKIP_BUILD    set to 1 to upload an existing .deb only
#   TEENVA_DEB_PATH      path to an existing .deb when TEENVA_SKIP_BUILD=1
#
# Uses password login only (no SSH key). Prefers `sshpass` when installed
# (`sudo apt install sshpass`); otherwise uses SSH_ASKPASS.
# Needs: Node.js 24, pnpm, fakeroot, dpkg-deb, and the usual Linux build deps.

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
LOCAL_DEPLOY=0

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

deb_arch_of() {
	case "$1" in
		x64) echo amd64 ;;
		arm64) echo arm64 ;;
		*) die "unsupported arch for .deb: $1" ;;
	esac
}

prompt_deploy_login() {
	if [[ -z "${TEENVA_DEPLOY_USER:-}" ]]; then
		read -r -p "SSH username [teenva]: " DEPLOY_USER
		DEPLOY_USER="${DEPLOY_USER:-teenva}"
	else
		DEPLOY_USER="${TEENVA_DEPLOY_USER}"
	fi

	if [[ -z "${TEENVA_DEPLOY_HOST:-}" ]]; then
		read -r -p "Server IP or host [127.0.0.1]: " DEPLOY_HOST
		DEPLOY_HOST="${DEPLOY_HOST:-127.0.0.1}"
	else
		DEPLOY_HOST="${TEENVA_DEPLOY_HOST}"
	fi
	[[ -n "${DEPLOY_HOST}" ]] || die "server IP or host is required"

	case "${DEPLOY_HOST}" in
		localhost | 127.0.0.1 | ::1)
			LOCAL_DEPLOY=1
			echo "==> host is local; the .deb will be copied without SSH"
			return
			;;
	esac

	if [[ -z "${TEENVA_DEPLOY_PASSWORD:-}" ]]; then
		read -r -s -p "SSH password: " DEPLOY_PASSWORD
		echo
	else
		DEPLOY_PASSWORD="${TEENVA_DEPLOY_PASSWORD}"
	fi
	[[ -n "${DEPLOY_PASSWORD}" ]] || die "SSH password is required"
}

setup_password_ssh() {
	[[ "${LOCAL_DEPLOY}" == "1" ]] && return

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

	PASS_FILE="$(mktemp "${TMPDIR:-/tmp}/teenva-ssh-pass.XXXXXX")"
	ASKPASS_FILE="$(mktemp "${TMPDIR:-/tmp}/teenva-ssh-askpass.XXXXXX")"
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

	if [[ "${LOCAL_DEPLOY}" == "1" ]]; then
		echo "==> installing into ${DEPLOY_DIR}"
		mkdir -p "${DEPLOY_DIR}"
		cp -f "${src}" "${DEPLOY_DIR}/${dest_name}.partial"
		mv "${DEPLOY_DIR}/${dest_name}.partial" "${DEPLOY_DIR}/${dest_name}"
		ls -lh "${DEPLOY_DIR}/${dest_name}"
		return
	fi

	echo "==> ensuring remote download folder exists"
	remote "mkdir -p '${DEPLOY_DIR}'"
	echo "==> uploading ${dest_name}"
	run_scp "${src}" "${DEPLOY_USER}@${DEPLOY_HOST}:${DEPLOY_DIR}/${dest_name}.partial"
	remote "mv '${DEPLOY_DIR}/${dest_name}.partial' '${DEPLOY_DIR}/${dest_name}'"
	remote "ls -lh '${DEPLOY_DIR}/${dest_name}'"
}

case "$(uname -m)" in
	aarch64 | arm64) DEFAULT_ARCH=arm64 ;;
	x86_64 | amd64) DEFAULT_ARCH=x64 ;;
	*) die "unsupported Linux CPU: $(uname -m)" ;;
esac
ARCH="${TEENVA_ARCH:-${DEFAULT_ARCH}}"
case "${ARCH}" in
	arm64 | x64) ;;
	*) die "TEENVA_ARCH must be arm64 or x64 (got ${ARCH})" ;;
esac
DEB_ARCH="$(deb_arch_of "${ARCH}")"

[[ "$(uname -s)" == "Linux" ]] || die "run this script on Ubuntu/Linux"

need node
need pnpm
need fakeroot
need dpkg-deb

echo "Teenva Coder Ubuntu publish"
echo "Enter the SSH login for the download server (use 127.0.0.1 when building here)."
prompt_deploy_login
if [[ "${LOCAL_DEPLOY}" != "1" ]]; then
	need scp
	need ssh
	setup_password_ssh
fi

VERSION="$(node -p "require('./package.json').version")"
REMOTE_NAME="TeenvaCoder-ubuntu-${ARCH}-${VERSION}.deb"
STAGING_DIR="${REPO_ROOT}/.build/teenva-publish/ubuntu"
APP_DIR="${PARENT_DIR}/Teenva-Coder-linux-${ARCH}"
LOCAL_DEB="${STAGING_DIR}/${REMOTE_NAME}"
DEB_OUT_DIR="${REPO_ROOT}/.build/linux/deb/${DEB_ARCH}/deb"

# Avoid the Microsoft sysroot download that often times out on prepare-deb.
export TEENVA_USE_REFERENCE_LINUX_DEPS="${TEENVA_USE_REFERENCE_LINUX_DEPS:-1}"

if [[ "${TEENVA_SKIP_BUILD:-0}" == "1" ]]; then
	SRC_DEB="${TEENVA_DEB_PATH:-}"
	[[ -n "${SRC_DEB}" ]] || die "TEENVA_SKIP_BUILD=1 needs TEENVA_DEB_PATH"
	[[ -f "${SRC_DEB}" ]] || die "DEB not found: ${SRC_DEB}"
	upload "${SRC_DEB}" "${REMOTE_NAME}"
	echo "==> done. Open https://ai.teenvaai.in/auth — Ubuntu should be downloadable."
	exit 0
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
[[ "${NODE_MAJOR}" == "24" ]] || die "Node.js 24 is required (see .nvmrc). Current: $(node -v). Run: nvm install && nvm use"

if [[ "${TEENVA_SKIP_INSTALL:-0}" != "1" ]]; then
	echo "==> pnpm install"
	pnpm install
fi

if [[ -d "${APP_DIR}" && "${TEENVA_FORCE_APP_BUILD:-0}" != "1" ]]; then
	echo "==> reusing existing app at ${APP_DIR}"
	echo "    (set TEENVA_FORCE_APP_BUILD=1 to rebuild it)"
else
	echo "==> building Teenva Coder for linux-${ARCH}"
	pnpm run gulp "vscode-linux-${ARCH}-min"
fi
[[ -d "${APP_DIR}" ]] || die "build finished but the app folder is missing: ${APP_DIR}"

echo "==> preparing .deb (reference Linux dependencies; no sysroot download)"
pnpm run gulp "vscode-linux-${ARCH}-prepare-deb"
echo "==> building .deb"
pnpm run gulp "vscode-linux-${ARCH}-build-deb"

RAW_DEB="$(find "${DEB_OUT_DIR}" -maxdepth 1 -type f -name '*.deb' | head -n 1 || true)"
[[ -n "${RAW_DEB}" && -f "${RAW_DEB}" ]] || die "DEB was not created under ${DEB_OUT_DIR}"

mkdir -p "${STAGING_DIR}"
cp -f "${RAW_DEB}" "${LOCAL_DEB}"

upload "${LOCAL_DEB}" "${REMOTE_NAME}"
echo "==> done. Open https://ai.teenvaai.in/auth — Ubuntu should be downloadable."
