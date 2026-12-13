#!/usr/bin/env bash
# Unpacks a Claude Desktop bundle, checks its content, and starts the server as its manifest says.
# Usage: smoke-mcpb.sh FILE.mcpb
#   The file is only read. No user settings are given, so the manifest's defaults must be enough.
#   A very short checkout path, such as /app, can match ordinary text in a dependency and fail the check.
# Exit 2: wrong usage, checked before any npm call. Exit 1: a failed check.
# Not part of `npm test`.
set -euo pipefail

# Argument handling runs before the cd below, so a relative path means what the caller meant.
if [ "$#" -ne 1 ]; then
  echo "smoke-mcpb: usage: smoke-mcpb.sh FILE.mcpb" >&2
  exit 2
fi
case "$1" in
  *.mcpb) ;;
  *) echo "smoke-mcpb: $1 is not a .mcpb file" >&2; exit 2 ;;
esac
if [ ! -f "$1" ]; then
  echo "smoke-mcpb: $1 is not a .mcpb file" >&2
  exit 2
fi
case "$1" in
  /*) BUNDLE="$1" ;;
  *) BUNDLE="$PWD/$1" ;;
esac

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT=$(pwd)

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
# App data folders have spaces in their names.
EXTENSION="$WORK/Claude Extensions/weather mcp"
mkdir -p "$WORK/home" "$WORK/empty" "$EXTENSION"

(cd tools/mcpb && npm ci --ignore-scripts --no-audit --no-fund >"$WORK/packer-install.log" 2>&1) \
  || { echo "smoke-mcpb: installing the packer failed" >&2; cat "$WORK/packer-install.log" >&2; exit 1; }

"$ROOT/tools/mcpb/node_modules/.bin/mcpb" unpack "$BUNDLE" "$EXTENSION" >"$WORK/unpack.log" 2>&1 \
  || { echo "smoke-mcpb: mcpb unpack failed" >&2; cat "$WORK/unpack.log" >&2; exit 1; }

node tools/mcpb/resolve.mjs "$EXTENSION" "$WORK/launcher" "$ROOT" \
  || { echo "smoke-mcpb: the bundle failed its checks" >&2; exit 1; }

# shellcheck disable=SC2207
# The path travels in the environment, not argv: derived-facts.mjs treats argv[1] naming itself as a CLI run.
BASIC=($(DERIVED_FACTS="$ROOT/scripts/lib/derived-facts.mjs" node -e "import(require('node:url').pathToFileURL(process.env.DERIVED_FACTS).href).then(m => console.log(m.basicPresetNames().join(' ')))"))

# ENABLED_TOOLS is not set here: the manifest must supply it.
set +e
STDIO_OUT=$(cd "$WORK/empty" && env -i PATH="$PATH" HOME="$WORK/home" \
  node "$ROOT/scripts/lib/smoke-stdio.mjs" "$WORK/launcher" "${BASIC[@]}" 2>"$WORK/stdio.err")
STDIO_RC=$?
set -e
if [ "$STDIO_RC" -ne 0 ]; then
  echo "smoke-mcpb: the bundled server failed (exit $STDIO_RC)" >&2
  cat "$WORK/stdio.err" >&2
  exit 1
fi

VERSION=$(node -p 'require(process.argv[1]).version' "$EXTENSION/manifest.json")
echo "smoke-mcpb: OK — node $(node --version), bundle $VERSION, ${STDIO_OUT#ok } tools over stdio"
