#!/bin/sh
# A stand-in for `codex sandbox` in the sandbox verifier's tests. It skips
# the options up to `--` and runs the command after it, unless one of the
# command's arguments ends in `-<kind>` for a kind that FAKE_SANDBOX_DENY
# lists (space-separated, from inside, outside and read): that command
# fails without running, as the agent's sandbox refuses it. With
# FAKE_SANDBOX_LOG set, it adds each call's arguments, one per line, to
# that file.
set -eu
if [ -n "${FAKE_SANDBOX_LOG-}" ]; then printf '%s\n' "$@" >> "$FAKE_SANDBOX_LOG"; fi
[ "${1-}" = sandbox ] || exit 64
while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done
[ "$#" -gt 0 ] || exit 64
shift
for kind in ${FAKE_SANDBOX_DENY-}; do
  for part in "$@"; do
    case "$part" in *-"$kind") exit 1 ;; esac
  done
done
exec "$@"
