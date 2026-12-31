#!/usr/bin/env bash
# Copy the pinned Scavenge model and ONNX Runtime files into the download folder.
# This script does not upload anything unless TEENVA_PUBLISH_MODELS=1.
# Publishing still needs product-owner approval. macOS runtime files must be signed
# before they are served; this script only stages unsigned copies.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="${TEENVA_MODELS_SRC:-$ROOT/.cache/teenva-models}"
DEST="${TEENVA_MODELS_DOWNLOADS_DIR:-/ai-storage/downloads/teenva-models}"
VERSION="269f59be"
ORT="1.31.1"

die() {
	echo "error: $*" >&2
	exit 1
}

need() {
	command -v "$1" >/dev/null 2>&1 || die "missing command: $1"
}

need sha256sum
need mkdir
need cp

[ -d "$SRC/scavenge-270m/$VERSION" ] || die "missing $SRC/scavenge-270m/$VERSION"
[ -d "$SRC/onnxruntime/$ORT" ] || die "missing $SRC/onnxruntime/$ORT"

if [ "${TEENVA_PUBLISH_MODELS:-}" != "1" ]; then
	echo "Refusing to publish. Set TEENVA_PUBLISH_MODELS=1 after the product owner approves."
	echo "Source: $SRC"
	echo "Destination would be: $DEST"
	exit 2
fi

mkdir -p "$DEST/$VERSION" "$DEST/onnxruntime/$ORT"
cp -a "$SRC/scavenge-270m/$VERSION/." "$DEST/$VERSION/"
cp -a "$SRC/onnxruntime/$ORT/." "$DEST/onnxruntime/$ORT/"

if [ "$(uname -s)" = "Darwin" ]; then
	echo "Sign the macOS runtime files in $DEST/onnxruntime/$ORT/darwin-arm64 before serving them."
fi

echo "Staged model files in $DEST"
