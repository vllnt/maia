#!/bin/sh
# A stand-in for the CLI under test, run as `sh fake-maia.sh --json <arguments>`.
# $FAKE_MAIA_REPLIES holds one `<arguments joined by _>.json` file per command
# the fake knows, printed to stdout, or to stderr when a `.status` file beside
# it holds a non-zero exit code. On its nth call, a command answers with
# `<name>#<n>.json` instead when that file exists, so a command can answer
# differently each time. A call without `--json` first answers from the
# name `text_<arguments joined by _>`, for a command a person reads as text.
# A `.stderr` file beside it is printed to stderr first, whatever the exit
# code. Any other command is an unknown command (64). It reads its standard input
# to the end first, so a caller that pipes input never writes to a closed
# pipe.
[ -t 0 ] || cat > /dev/null
if [ "$1" = "--json" ]; then shift; name=; else name=text; fi
for argument in "$@"; do name="${name:+${name}_}${argument}"; done
reply="${FAKE_MAIA_REPLIES}/${name}"
call=1
while [ -e "${reply}#${call}.called" ]; do call=$((call + 1)); done
: > "${reply}#${call}.called"
[ -f "${reply}#${call}.json" ] && reply="${reply}#${call}"
if [ ! -f "${reply}.json" ]; then
  echo '{"error":{"code":"usage","message":"unknown command"},"ok":false}' >&2
  exit 64
fi
status=0
[ -f "${reply}.status" ] && read -r status < "${reply}.status"
[ -f "${reply}.stderr" ] && cat "${reply}.stderr" >&2
if [ "${status}" -eq 0 ]; then cat "${reply}.json"; else cat "${reply}.json" >&2; fi
exit "${status}"
