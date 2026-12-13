#!/usr/bin/env bash
# Packs the Claude Desktop bundle (.mcpb) from this checkout's build.
# Usage: pack-mcpb.sh [--tag vX.Y.Z] [output.mcpb]
#   Default output: weather-mcp.mcpb at the repo root. Run `npm run build` first: nothing here builds.
#   --tag: refuse unless it is exactly "v" plus package.json's version (the release workflow passes it).
# Exit 2: wrong usage, a bad output path, a tag mismatch, or no dist/index.js. All checked before any npm call.
# Not part of `npm test`.
set -euo pipefail

TAG=""
HAVE_TAG=0
OUTPUT=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --tag)
      if [ "$#" -lt 2 ]; then
        echo "pack-mcpb: --tag needs a value" >&2
        exit 2
      fi
      TAG="$2"
      HAVE_TAG=1
      shift 2
      ;;
    *.mcpb)
      if [ -n "$OUTPUT" ]; then
        echo "pack-mcpb: usage: pack-mcpb.sh [--tag vX.Y.Z] [output.mcpb]" >&2
        exit 2
      fi
      # Made absolute from the caller's directory, before the cd below.
      case "$1" in
        /*) OUTPUT="$1" ;;
        *) OUTPUT="$PWD/$1" ;;
      esac
      shift
      ;;
    *)
      echo "pack-mcpb: $1 is not a .mcpb output path" >&2
      exit 2
      ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT=$(pwd)
[ -n "$OUTPUT" ] || OUTPUT="$ROOT/weather-mcp.mcpb"

# -L is tested apart from -e: a dangling link fails -e and would be replaced by the move below.
if [ -L "$OUTPUT" ] || { [ -e "$OUTPUT" ] && [ ! -f "$OUTPUT" ]; }; then
  echo "pack-mcpb: $OUTPUT exists and is not a regular file; refusing to replace it" >&2
  exit 2
fi

if [ "$HAVE_TAG" -eq 1 ]; then
  VERSION=$(node -p "require('./package.json').version")
  if [ "$TAG" != "v$VERSION" ]; then
    echo "pack-mcpb: tag '$TAG' is not v$VERSION (package.json)" >&2
    exit 2
  fi
fi

if [ ! -f dist/index.js ]; then
  echo "pack-mcpb: dist/index.js is missing; run npm run build first" >&2
  exit 2
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
STAGE="$WORK/stage"
mkdir -p "$STAGE"

(cd tools/mcpb && npm ci --ignore-scripts --no-audit --no-fund >"$WORK/packer-install.log" 2>&1) \
  || { echo "pack-mcpb: installing the packer failed" >&2; cat "$WORK/packer-install.log" >&2; exit 1; }

cp -R dist "$STAGE/dist"
cp package.json package-lock.json LICENSE README.md "$STAGE/"
# --include=optional: a machine set to skip optional packages must not ship a bundle without lightning.
(cd "$STAGE" && npm ci --omit=dev --include=optional --ignore-scripts --no-audit --no-fund >"$WORK/install.log" 2>&1) \
  || { echo "pack-mcpb: installing production dependencies failed" >&2; cat "$WORK/install.log" >&2; exit 1; }

node tools/mcpb/manifest.mjs "$STAGE/manifest.json"

# Packed beside the stage, then moved: a failed pack leaves nothing at the output path.
"$ROOT/tools/mcpb/node_modules/.bin/mcpb" pack "$STAGE" "$WORK/weather-mcp.mcpb" >"$WORK/pack.log" 2>&1 \
  || { echo "pack-mcpb: mcpb pack failed" >&2; cat "$WORK/pack.log" >&2; exit 1; }
mv -f "$WORK/weather-mcp.mcpb" "$OUTPUT"

echo "pack-mcpb: wrote $OUTPUT ($(wc -c <"$OUTPUT") bytes)"
