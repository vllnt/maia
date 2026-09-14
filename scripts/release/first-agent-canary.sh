#!/bin/sh
# Publish the prepared first Agent canary through the existing guarded script.
set -eu

if [ "$#" -ne 0 ]; then
  printf '%s\n' 'Run this script without arguments.' >&2
  exit 2
fi

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
ARTIFACTS="$ROOT/.artifacts/task186-agent-canary"
MANIFEST="$ARTIFACTS/agent-canary.json"

if [ ! -f "$MANIFEST" ]; then
  printf '%s\n' "Prepared artifact not found: $MANIFEST" >&2
  printf '%s\n' 'See scripts/release/agent-canary.md for preparation instructions.' >&2
  exit 1
fi

VERSION=$(node -e '
  const manifest = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (manifest.package !== "@maiaos/agent" || manifest.tag !== "canary" || typeof manifest.version !== "string") {
    throw new Error("Expected a prepared Agent canary manifest.");
  }
  process.stdout.write(manifest.version);
' "$MANIFEST")

node "$ROOT/scripts/release/agent-canary.mjs" inspect \
  --directory="$ARTIFACTS" --version="$VERSION"

if [ ! -t 0 ] || [ ! -t 1 ]; then
  printf '%s\n' 'Run in an interactive terminal for npm login and release confirmation.' >&2
  exit 2
fi
if [ "$(id -u)" -eq 0 ]; then
  printf '%s\n' 'Run as your normal user, without sudo.' >&2
  exit 2
fi

umask 077
AUTH_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/maia-first-canary.XXXXXXXX")
AUTH_ROOT=$(CDPATH= cd -- "$AUTH_ROOT" && pwd -P)
trap 'rm -rf -- "$AUTH_ROOT"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
NPM_CONFIG="$AUTH_ROOT/user.npmrc"
: > "$NPM_CONFIG"
: > "$AUTH_ROOT/global.npmrc"
mkdir "$AUTH_ROOT/home"

printf '\n%s\n' 'Complete npm browser login and 2FA, then confirm the exact canary release.'
(
  cd -- "$AUTH_ROOT"
  env -i PATH="$PATH" HOME="$AUTH_ROOT/home" \
    npm_config_userconfig="$NPM_CONFIG" \
    npm_config_globalconfig="$AUTH_ROOT/global.npmrc" \
    npm_config_cache="$AUTH_ROOT/cache" \
    npm login --auth-type=web --registry=https://registry.npmjs.org/
)
chmod 600 "$NPM_CONFIG"
node "$ROOT/scripts/release/agent-canary.mjs" publish \
  --directory="$ARTIFACTS" --version="$VERSION" --npm-config="$NPM_CONFIG"
