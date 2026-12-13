#!/usr/bin/env bash
# Checks a built container image as a user would run it, over stdio and over HTTP.
# Usage: smoke-image.sh IMAGE
#   IMAGE must exist locally and be built with the VERSION and REVISION arguments.
#   The script never pulls, builds or deletes an image.
#   CONTAINER_ENGINE names the engine (one command, no arguments). Default: docker, then podman.
# Exit: 0 all checks passed, 1 a check failed, 2 wrong usage or no container engine.
# Not part of `npm test`.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ] || [ "${1#-}" != "$1" ]; then
  echo "smoke-image: usage: smoke-image.sh IMAGE" >&2
  exit 2
fi
IMAGE="$1"

ENGINE="${CONTAINER_ENGINE:-}"
if [ -z "$ENGINE" ]; then
  if command -v docker >/dev/null; then ENGINE=docker; else ENGINE=podman; fi
fi
if ! command -v "$ENGINE" >/dev/null; then
  echo "smoke-image: no container engine: install docker or podman, or set CONTAINER_ENGINE" >&2
  exit 2
fi

ROOT=$(CDPATH='' cd -- "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DATA=/home/node/.weather-mcp
PREFIX="weather-mcp-smoke-$$-$RANDOM"
CONTAINERS=()
VOLUME=""

WORK=$(mktemp -d)
cleanup() {
  local name
  for name in ${CONTAINERS[@]+"${CONTAINERS[@]}"}; do
    "$ENGINE" rm -f "$name" >/dev/null 2>&1 || echo "smoke-image: could not remove container $name" >&2
  done
  if [ -n "$VOLUME" ]; then
    "$ENGINE" volume rm -f "$VOLUME" >/dev/null 2>&1 || echo "smoke-image: could not remove volume $VOLUME" >&2
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# Every container is named before it starts, so cleanup also finds one that outlived its client.
# Newest first, and one per call: Podman refuses to remove a container whose network another one
# still uses, even when both are named in the same call.
name_container() {
  NAME="$PREFIX-$1"
  CONTAINERS=("$NAME" ${CONTAINERS[@]+"${CONTAINERS[@]}"})
}

# fail MESSAGE: prints the check that failed, then the log of its container.
fail() {
  echo "smoke-image: $1" >&2
  if [ -s "$WORK/log" ]; then
    echo "--- container log ---" >&2
    cat "$WORK/log" >&2
  fi
  exit 1
}

# box NAME OPTION... IMAGE COMMAND...: one throwaway container; stdout to $WORK/out, stderr to $WORK/log.
box() {
  name_container "$1"
  shift
  timeout -k 5 "${LIMIT:-60}" "$ENGINE" run --rm --pull=never --name "$NAME" "$@" >"$WORK/out" 2>"$WORK/log"
}

# 1. Config
"$ENGINE" image inspect "$IMAGE" >"$WORK/inspect.json" 2>"$WORK/log" \
  || fail "config check: could not inspect $IMAGE (it must already exist; this script never pulls)"
box package --network none "$IMAGE" cat /app/package.json \
  || fail "config check: could not read /app/package.json from the image"
mv "$WORK/out" "$WORK/package.json"

# shellcheck disable=SC2016
SUMMARY=$(WORK="$WORK" node -e '
  const read = (name) => JSON.parse(require("node:fs").readFileSync(`${process.env.WORK}/${name}`, "utf8"));
  const image = read("inspect.json")[0];
  const pkg = read("package.json");
  const config = image.Config;
  const labels = config.Labels ?? {};
  const oci = "org.opencontainers.image.";
  const problems = [];
  const same = (what, got, want) => {
    if (got !== want) problems.push(`${what} is ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  };
  same("user", config.User, "node");
  same("command", JSON.stringify(config.Cmd), JSON.stringify(["node", "dist/index.js"]));
  const expected = {
    [`${oci}title`]: undefined,
    [`${oci}description`]: undefined,
    [`${oci}source`]: "https://github.com/weather-mcp/weather-mcp",
    [`${oci}licenses`]: pkg.license,
    [`${oci}version`]: pkg.version,
    [`${oci}revision`]: undefined,
    "io.modelcontextprotocol.server.name": pkg.mcpName,
  };
  for (const [name, want] of Object.entries(expected)) {
    if (!labels[name]) problems.push(`label ${name} is missing or empty`);
    else if (want !== undefined) same(`label ${name}`, labels[name], want);
  }
  const revision = labels[`${oci}revision`];
  if (revision && !/^[0-9a-f]{40}$/.test(revision)) {
    problems.push(`label ${oci}revision is ${JSON.stringify(revision)}, expected 40 hex characters`);
  }
  if (problems.length > 0) {
    console.error(problems.join("; "));
    process.exit(1);
  }
  console.log(`${image.Os}/${image.Architecture}, server ${pkg.version}`);
' 2>"$WORK/problems") || fail "config check: $(cat "$WORK/problems")"

# 2. Files
box files --network none "$IMAGE" ls -A /app || fail "files check: could not list /app"
EXPECTED=(LICENSE README.md dist node_modules package.json)
EXTRA=$(printf '%s\n' "${EXPECTED[@]}" | command grep -vxFf - "$WORK/out" || true)
MISSING=$(printf '%s\n' "${EXPECTED[@]}" | command grep -vxFf "$WORK/out" || true)
if [ -n "$EXTRA$MISSING" ]; then
  fail "files check: /app differs; unexpected: [${EXTRA//$'\n'/, }] missing: [${MISSING//$'\n'/, }]"
fi

box home --network none "$IMAGE" sh -c "ls -A /home/node && ls -A $DATA" \
  || fail "files check: could not list /home/node and $DATA"
HELD=$(cat "$WORK/out")
if [ "$HELD" != .weather-mcp ]; then
  fail "files check: /home/node must hold only an empty .weather-mcp, found: [${HELD//$'\n'/, }]"
fi

box private --network none "$IMAGE" find /app -path /app/node_modules -prune -o \
  '(' -name '.env*' -o -name .npmrc -o -name '.mcpregistry_*' -o -name locations.json -o -name '*.test.*' ')' -print \
  || fail "files check: could not search /app"
HELD=$(cat "$WORK/out")
if [ -n "$HELD" ]; then
  fail "files check: private or test files in the image: [${HELD//$'\n'/, }]"
fi

# mqtt is an optional dependency: without it the server starts, but lightning does not work.
box mqtt --network none "$IMAGE" test -f /app/node_modules/mqtt/package.json \
  || fail "files check: node_modules/mqtt is missing, so get_lightning_activity cannot work"

# 3. User and data folder
box user --network none "$IMAGE" sh -c "id -u && stat -c '%a %U' $DATA" \
  || fail "user check: could not read the user id and $DATA"
HELD=$(cat "$WORK/out")
if [ "$HELD" != $'1000\n700 node' ]; then
  fail "user check: user id, then mode and owner of $DATA: [${HELD//$'\n'/, }], expected [1000, 700 node]"
fi

VOLUME="$PREFIX-data"
box volume --network none -v "$VOLUME:$DATA" "$IMAGE" \
  sh -c "stat -c '%a %U' $DATA && touch $DATA/probe && rm $DATA/probe" \
  || fail "volume check: a new named volume at $DATA is not writable"
HELD=$(cat "$WORK/out")
if [ "$HELD" != '700 node' ]; then
  fail "volume check: a new named volume at $DATA is [$HELD], expected [700 node]"
fi

# 4. stdio
# shellcheck disable=SC2207
# The path travels in the environment, not argv: derived-facts.mjs treats argv[1] naming itself as a CLI run.
BASIC=($(DERIVED_FACTS="$ROOT/scripts/lib/derived-facts.mjs" node -e "import(require('node:url').pathToFileURL(process.env.DERIVED_FACTS).href).then(m => console.log(m.basicPresetNames().join(' ')))"))

# smoke-stdio.mjs takes one executable and no arguments.
name_container stdio
{
  echo '#!/usr/bin/env bash'
  printf 'exec %q run -i --rm --pull=never --name %q --read-only --cap-drop ALL %q\n' "$ENGINE" "$NAME" "$IMAGE"
} >"$WORK/launch"
chmod +x "$WORK/launch"
STDIO_OUT=$(node "$ROOT/scripts/lib/smoke-stdio.mjs" "$WORK/launch" "${BASIC[@]}" 2>"$WORK/log") \
  || fail "stdio check: the server did not complete the handshake with the basic tools"
TOOLS=${STDIO_OUT#ok }

# 5. HTTP without settings
RC=0
LIMIT=15 box refuse --network none "$IMAGE" node dist/http.js || RC=$?
if [ "$RC" -eq 124 ] || [ "$RC" -eq 137 ]; then
  fail "HTTP refusal check: the server hung without settings (killed after 15 s)"
fi
if [ "$RC" -ne 1 ] \
  || ! command grep -qF 'HTTP entry refused to start' "$WORK/log" \
  || ! command grep -qF 'WEATHER_HTTP_PUBLIC_URL is required' "$WORK/log"; then
  fail "HTTP refusal check: the server did not refuse as expected without settings (exit $RC)"
fi

# 6. HTTP with settings
# An http issuer is allowed on loopback only, so a stub issuer shares its network with the server.
# The port belongs to the container that owns the network: it is published on the stub.
ISSUER=http://127.0.0.1:9000
STUB_JS="
  const issuer = '$ISSUER';
  const metadata = JSON.stringify({
    issuer,
    authorization_endpoint: issuer + '/authorize',
    token_endpoint: issuer + '/token',
    jwks_uri: issuer + '/jwks',
    response_types_supported: ['code'],
  });
  require('node:http')
    .createServer((req, res) => res.setHeader('content-type', 'application/json').end(metadata))
    .listen(9000, '127.0.0.1', () => console.log('issuer ready'));
"
name_container issuer
STUB="$NAME"
"$ENGINE" run -d --pull=never --name "$STUB" -p 127.0.0.1::3939 "$IMAGE" node -e "$STUB_JS" >/dev/null 2>"$WORK/log" \
  || fail "HTTP check: could not start the stub issuer"
READY=""
for _ in $(seq 75); do
  "$ENGINE" logs "$STUB" >"$WORK/log" 2>&1 || true
  if command grep -qF 'issuer ready' "$WORK/log"; then READY=1; break; fi
  sleep 0.2
done
[ -n "$READY" ] || fail "HTTP check: the stub issuer was not ready within 15 s"

ADDRESS=$("$ENGINE" port "$STUB" 3939/tcp 2>"$WORK/log") || fail "HTTP check: the engine published no port"
name_container http
SERVER="$NAME"
"$ENGINE" run -d --pull=never --name "$SERVER" --network "container:$STUB" --read-only --cap-drop ALL \
  -e WEATHER_HTTP_PUBLIC_URL=http://127.0.0.1:3939/mcp -e "WEATHER_OAUTH_ISSUER=$ISSUER" \
  "$IMAGE" node dist/http.js >/dev/null 2>"$WORK/log" \
  || fail "HTTP check: could not start the server container"

# shellcheck disable=SC2016
if ! HEALTH_URL="http://$ADDRESS/healthz" node -e '
  const deadline = Date.now() + 15_000;
  const poll = async () => {
    let last = "no answer";
    while (Date.now() < deadline) {
      try {
        const res = await fetch(process.env.HEALTH_URL, { signal: AbortSignal.timeout(2_000) });
        const body = (await res.text()).trim();
        if (res.status === 200 && body === `{"status":"ok"}`) return;
        last = `${res.status} ${body.slice(0, 200)}`;
      } catch (err) {
        last = err.cause?.code ?? err.name;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    console.error(last);
    process.exitCode = 1;
  };
  poll();
' 2>"$WORK/problems"; then
  "$ENGINE" logs "$SERVER" >"$WORK/log" 2>&1 || true
  fail "HTTP check: /healthz did not answer 200 {\"status\":\"ok\"} within 15 s (last: $(cat "$WORK/problems"))"
fi

# 7. Clean stop: 137 means that the engine had to kill it.
"$ENGINE" stop -t 10 "$SERVER" >/dev/null 2>"$WORK/log" || fail "stop check: the engine could not stop the server"
"$ENGINE" logs "$SERVER" >"$WORK/log" 2>&1 || true
RC=$("$ENGINE" container inspect --format '{{.State.ExitCode}}' "$SERVER") \
  || fail "stop check: could not read the server's exit code"
[ "$RC" = 0 ] || fail "stop check: the HTTP server exited $RC on SIGTERM, expected 0"

box version --network none "$IMAGE" node --version || fail "could not read the Node version"
echo "smoke-image: OK — $SUMMARY, node $(cat "$WORK/out"), $TOOLS tools over stdio, HTTP answered and stopped cleanly"
