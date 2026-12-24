#!/usr/bin/env bash
# Installs a packed tarball into an empty consumer and checks both entries as a user would.
# First it checks the file list: both entries, no source maps, nothing from dist/sources.
# Usage: smoke-tarball.sh [path/to/package.tgz]
#   No argument: packs this checkout. Run `npm run build` first: npm pack runs no build here.
#   With an argument: smokes that file, packs nothing, and never deletes, moves or rewrites it.
# Not part of `npm test`.
set -euo pipefail

# Argument handling runs before the cd below, so a relative path means what the caller meant.
if [ "$#" -gt 1 ]; then
  echo "smoke-tarball: usage: smoke-tarball.sh [package.tgz]" >&2
  exit 2
fi
GIVEN=""
if [ "$#" -eq 1 ]; then
  case "$1" in
    *.tgz) ;;
    *) echo "smoke-tarball: $1 is not a .tgz file" >&2; exit 2 ;;
  esac
  if [ ! -f "$1" ]; then
    echo "smoke-tarball: $1 is not a .tgz file" >&2
    exit 2
  fi
  # Made absolute by prefixing the caller's directory, with no cd and no command substitution:
  # $(...) strips trailing newlines, so a rebuilt path could name a sibling directory, and a
  # parent named "-" would make cd read OLDPWD. The path the -f test checked is the one installed.
  case "$1" in
    /*) GIVEN="$1" ;;
    *) GIVEN="$PWD/$1" ;;
  esac
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT=$(pwd)

if [ -z "$GIVEN" ] && { [ ! -f dist/index.js ] || [ ! -f dist/http.js ]; }; then
  echo "smoke-tarball: dist/index.js or dist/http.js is missing; run npm run build first" >&2
  exit 2
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/home" "$WORK/consumer"

if [ -n "$GIVEN" ]; then
  TARBALL="$GIVEN"
else
  npm pack --pack-destination "$WORK" --silent >/dev/null
  shopt -s nullglob
  TARBALLS=("$WORK"/*.tgz)
  shopt -u nullglob
  if [ "${#TARBALLS[@]}" -ne 1 ]; then
    echo "smoke-tarball: expected exactly one tarball, found ${#TARBALLS[@]}" >&2
    exit 1
  fi
  TARBALL="${TARBALLS[0]}"
fi

# What ships: both entries, and neither source maps (they point at src/, which is not in the
# package) nor dist/sources (offline contributor commands; the server does not import it).
tar -tzf "$TARBALL" >"$WORK/files.txt"
for entry in package/dist/index.js package/dist/http.js; do
  if ! grep -qxF "$entry" "$WORK/files.txt"; then
    echo "smoke-tarball: the tarball has no $entry" >&2
    exit 1
  fi
done
# awk and not `if grep`: a scan that fails must stop the script (`set -e`), and not count as "nothing found".
UNWANTED=$(awk '/\.map$/ || /^package\/dist\/sources\// { if (++n <= 5) print }' "$WORK/files.txt")
if [ -n "$UNWANTED" ]; then
  echo "smoke-tarball: the tarball holds files that should not ship:" >&2
  echo "$UNWANTED" >&2
  exit 1
fi

(
  cd "$WORK/consumer"
  npm init -y >/dev/null
  npm install --no-audit --no-fund "$TARBALL" >"$WORK/install.log" 2>&1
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
