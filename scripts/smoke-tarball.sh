#!/usr/bin/env bash
# Installs the packed tarball into an empty consumer and checks both entries as a user would.
# Run `npm run build` first: npm pack runs no build here. Not part of `npm test`.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT=$(pwd)

if [ ! -f dist/index.js ] || [ ! -f dist/http.js ]; then
  echo "smoke-tarball: dist/index.js or dist/http.js is missing; run npm run build first" >&2
  exit 2
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/home" "$WORK/consumer"

npm pack --pack-destination "$WORK" --silent >/dev/null
shopt -s nullglob
TARBALLS=("$WORK"/*.tgz)
shopt -u nullglob
if [ "${#TARBALLS[@]}" -ne 1 ]; then
  echo "smoke-tarball: expected exactly one tarball, found ${#TARBALLS[@]}" >&2
  exit 1
fi

(
  cd "$WORK/consumer"
  npm init -y >/dev/null
  npm install --no-audit --no-fund "${TARBALLS[0]}" >"$WORK/install.log" 2>&1
) || { echo "smoke-tarball: npm install of the tarball failed" >&2; cat "$WORK/install.log" >&2; exit 1; }

BIN="$WORK/consumer/node_modules/.bin"

# shellcheck disable=SC2207
# The path travels in the environment, not argv: derived-facts.mjs treats argv[1] naming itself as a CLI run.
BASIC=($(DERIVED_FACTS="$ROOT/scripts/lib/derived-facts.mjs" node -e "import(require('node:url').pathToFileURL(process.env.DERIVED_FACTS).href).then(m => console.log(m.basicPresetNames().join(' ')))"))

set +e
STDIO_OUT=$(env -i PATH="$PATH" HOME="$WORK/home" ENABLED_TOOLS=basic \
  node "$ROOT/scripts/lib/smoke-stdio.mjs" "$BIN/weather-mcp" "${BASIC[@]}" 2>"$WORK/stdio.err")
STDIO_RC=$?
set -e
if [ "$STDIO_RC" -ne 0 ]; then
  echo "smoke-tarball: stdio entry failed (exit $STDIO_RC)" >&2
  cat "$WORK/stdio.err" >&2
  exit 1
fi
TOOLS=${STDIO_OUT#ok }

set +e
env -i PATH="$PATH" HOME="$WORK/home" timeout -k 5 15 "$BIN/weather-mcp-http" >"$WORK/http.out" 2>"$WORK/http.err"
HTTP_RC=$?
set -e
if [ "$HTTP_RC" -eq 124 ] || [ "$HTTP_RC" -eq 137 ]; then
  echo "smoke-tarball: weather-mcp-http hung (killed after 15 s)" >&2
  cat "$WORK/http.err" >&2
  exit 1
fi
if [ "$HTTP_RC" -ne 1 ] \
  || ! command grep -qF 'HTTP entry refused to start' "$WORK/http.err" \
  || ! command grep -qF 'WEATHER_HTTP_PUBLIC_URL is required' "$WORK/http.err"; then
  echo "smoke-tarball: weather-mcp-http did not refuse as expected (exit $HTTP_RC)" >&2
  cat "$WORK/http.err" >&2
  exit 1
fi

echo "smoke-tarball: OK — node $(node --version), $TOOLS tools over stdio, weather-mcp-http refused as expected"
