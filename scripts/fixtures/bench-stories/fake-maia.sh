#!/bin/sh
# A stand-in for the CLI under test, run as `sh fake-maia.sh --json <arguments>`.
# $FAKE_MAIA_REPLIES holds one `<arguments joined by _>.json` file per command
# the fake knows, printed to stdout, or to stderr when a `.status` file beside
# it holds a non-zero exit code. Any other command is an unknown command (64).
shift
name=
for argument in "$@"; do name="${name:+${name}_}${argument}"; done
reply="${FAKE_MAIA_REPLIES}/${name}"
if [ ! -f "${reply}.json" ]; then
  echo '{"error":{"code":"usage","message":"unknown command"},"ok":false}' >&2
  exit 64
fi
status=0
[ -f "${reply}.status" ] && read -r status < "${reply}.status"
if [ "${status}" -eq 0 ]; then cat "${reply}.json"; else cat "${reply}.json" >&2; fi
exit "${status}"
