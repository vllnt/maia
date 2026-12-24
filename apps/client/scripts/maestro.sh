#!/bin/sh
# Runs the iOS shell's Maestro flows on maia-ios-<class> (ios-sim.sh makes it
# and installs the app), each flow a number of times (3 by default). Any
# failed run fails the whole run.
#
#   sh scripts/maestro.sh [--seeded] iphone|ipad [repeats]
#
# boot-not-paired needs no Node. With MAIA_NODE_URL and MAIA_PAIR_CODE it
# also runs pair-and-list: boot-not-paired clears the Keychain first, so each
# call needs a fresh code, which the first pair-and-list run redeems and later
# runs reuse. Only that first run may send the code: later runs get a
# MAIA_PAIR_FORM_TEXT the form never shows, so one that finds the pairing form
# again fails within seconds instead of sending a spent code (home.yaml).
# MAIA_SESSION_TITLE adds open-session, and MAIA_SEND_TEXT adds send-message,
# which starts a real turn on that Session per run; each run appends its
# number to the text so it can't match an earlier run's message. Screenshots
# and logs land in .artifacts/maestro/<class>/<flow>-<n>/ at the repository
# root.
set -eu

if [ "${1:-}" = "--seeded" ]; then
  shift
  exec node "$(cd "$(dirname "$0")" && pwd)/maestro-node.mjs" "$@"
fi

class="${1:-}"
repeats="${2:-3}"
case "$class" in
  iphone | ipad) ;;
  *)
    echo "usage: maestro.sh [--seeded] iphone|ipad [repeats]" >&2
    exit 64
    ;;
esac
case "$repeats" in
  '' | *[!0-9]*)
    echo "maestro.sh: repeats must be a positive number" >&2
    exit 64
    ;;
esac
if [ "$repeats" -lt 1 ]; then
  echo "maestro.sh: repeats must be a positive number" >&2
  exit 64
fi

client=$(cd "$(dirname "$0")/.." && pwd)
flows="$client/maestro"
out="$(cd "$client/../.." && pwd)/.artifacts/maestro/$class"
export MAESTRO_CLI_NO_ANALYTICS="${MAESTRO_CLI_NO_ANALYTICS:-1}"

name="maia-ios-$class"
udid=$(xcrun simctl list devices available |
  sed -n "s/^ *$name (\([0-9A-F-]*\)) .*/\1/p" | sed -n 1p)
if [ -z "$udid" ]; then
  echo "maestro.sh: no simulator $name; run: pnpm --filter @maiaos/client ios:sim $class" >&2
  exit 69
fi

# boot-not-paired clears the Keychain, so it runs before the flows that pair.
selected=boot-not-paired
[ "${MAIA_SKIP_BOOT:-0}" = 1 ] && selected=""
if [ -n "${MAIA_NODE_URL:-}" ] && [ -n "${MAIA_PAIR_CODE:-}" ]; then
  selected="${selected:+$selected }pair-and-list"
  [ -n "${MAIA_SESSION_TITLE:-}" ] && selected="$selected open-session"
  [ -n "${MAIA_SEND_TEXT:-}" ] && selected="$selected send-message"
else
  echo "maestro.sh: MAIA_NODE_URL or MAIA_PAIR_CODE unset; running the flows that need no Node"
fi

# The text the pairing form must show for a run to send the code (home.yaml):
# its own label until a run that may pair has started, then a text it never
# shows, because that run may have spent the code.
form_text="Pairing code"

# Runs one flow once (flow, output folder, run number), passing each MAIA_
# value that is set, and the text the pairing form must show.
run_flow() {
  file="$flows/$1.yaml"
  n="$3"
  set -- --device "$udid" test --test-output-dir "$2"
  for key in MAIA_NODE_URL MAIA_PAIR_CODE MAIA_SESSION_TITLE MAIA_SEND_TEXT; do
    eval "value=\${$key:-}"
    [ "$key" = MAIA_SEND_TEXT ] && [ -n "$value" ] && value="$value #$n"
    [ -n "$value" ] && set -- "$@" -e "$key=$value"
  done
  set -- "$@" -e "MAIA_PAIR_FORM_TEXT=$form_text"
  [ -n "${MAIA_SEND_TEXT:-}" ] && set -- "$@" -e \
    "MAIA_EXPECT_REPLY=${MAIA_EXPECT_REPLY:-$MAIA_SEND_TEXT} #$n${MAIA_EXPECT_REPLY:+.*}"
  maestro "$@" "$file"
}

failed=0
for flow in $selected; do
  run=1
  while [ "$run" -le "$repeats" ]; do
    echo "== $flow, run $run of $repeats, on $name"
    run_flow "$flow" "$out/$flow-$run" "$run" || failed=$((failed + 1))
    [ "$flow" = boot-not-paired ] || form_text="the code was sent by an earlier run"
    run=$((run + 1))
  done
done

if [ "$failed" -gt 0 ]; then
  echo "maestro.sh: $failed failed run(s) on $name; see $out" >&2
  exit 1
fi
echo "maestro.sh: every run passed on $name"
