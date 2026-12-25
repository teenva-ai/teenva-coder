# Shared SSH login helpers for the Teenva Coder publish scripts.
# Source this file. Do not run it.

DEPLOY_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_ENV_FILE="${DEPLOY_SCRIPT_DIR}/.env"

_strip_env_value() {
	local value="$1"
	if [[ "${value}" =~ ^\"(.*)\"$ ]]; then
		printf '%s' "${BASH_REMATCH[1]}"
	elif [[ "${value}" =~ ^\'(.*)\'$ ]]; then
		printf '%s' "${BASH_REMATCH[1]}"
	else
		printf '%s' "${value}"
	fi
}

load_deploy_env_file() {
	local file="${1:-${DEPLOY_ENV_FILE}}"
	local line key value
	[[ -f "${file}" ]] || return 0
	while IFS= read -r line || [[ -n "${line}" ]]; do
		line="${line%$'\r'}"
		[[ -z "${line//[[:space:]]/}" ]] && continue
		[[ "${line}" =~ ^[[:space:]]*# ]] && continue
		if [[ "${line}" =~ ^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
			key="${BASH_REMATCH[2]}"
			value="$(_strip_env_value "${BASH_REMATCH[3]}")"
			# Keep a value already exported in the process environment.
			if [[ -z "${!key:-}" ]]; then
				printf -v "${key}" '%s' "${value}"
				export "${key}"
			fi
		fi
	done <"${file}"
}

_prompt_line() {
	local label="$1"
	local fallback="$2"
	local secret="${3:-0}"
	local entered=""
	local hint=""

	if [[ -n "${fallback}" ]]; then
		if [[ "${secret}" == "1" ]]; then
			hint=" [saved]"
		else
			hint=" [${fallback}]"
		fi
	fi

	if [[ "${secret}" == "1" ]]; then
		read -r -s -p "${label}${hint}: " entered
		echo >&2
	else
		read -r -p "${label}${hint}: " entered
	fi

	if [[ -n "${entered}" ]]; then
		printf '%s' "${entered}"
	else
		printf '%s' "${fallback}"
	fi
}

prompt_deploy_login() {
	local default_host="${1:-}"
	local allow_local="${2:-0}"
	local host_fallback user_fallback password_fallback

	load_deploy_env_file

	DEPLOY_PORT="${TEENVA_DEPLOY_PORT:-22}"
	DEPLOY_DIR="${TEENVA_DEPLOY_DIR:-/ai-storage/downloads/teenva-coder}"

	user_fallback="${TEENVA_DEPLOY_USER:-teenva}"
	host_fallback="${TEENVA_DEPLOY_HOST:-${default_host}}"
	password_fallback="${TEENVA_DEPLOY_PASSWORD:-}"

	echo "Press Enter to use the saved value from scripts/deploy/.env"

	DEPLOY_USER="$(_prompt_line "SSH username" "${user_fallback}" 0)"
	[[ -n "${DEPLOY_USER}" ]] || die "SSH username is required"

	DEPLOY_HOST="$(_prompt_line "Server IP or host" "${host_fallback}" 0)"
	[[ -n "${DEPLOY_HOST}" ]] || die "server IP or host is required"

	if [[ "${allow_local}" == "1" ]]; then
		case "${DEPLOY_HOST}" in
			localhost | 127.0.0.1 | ::1)
				LOCAL_DEPLOY=1
				echo "==> host is local; the .deb will be copied without SSH"
				return
				;;
		esac
	fi

	DEPLOY_PASSWORD="$(_prompt_line "SSH password" "${password_fallback}" 1)"
	[[ -n "${DEPLOY_PASSWORD}" ]] || die "SSH password is required"
}
