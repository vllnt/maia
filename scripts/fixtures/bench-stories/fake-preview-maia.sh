#!/bin/sh
# A stand-in for the CLI under test in the preview-stop runner's test, run as
# `sh fake-preview-maia.sh --json <arguments>`. $FAKE_PREVIEW_STATE is a
# folder that holds the word the dev server's processes carry (`marker`); the
# fake keeps the server's process group there and ends it with the system
# `kill`, as the shell's own takes no process group after `--`. A preview
# start runs a server of two processes that carry the word, then waits for
# the stop and fails with browser_preview_failed. With $FAKE_PREVIEW_STOP set
# to `at-once`, the stop ends the server before it answers; with `late`, it
# answers first and ends the server 5 seconds later; with `on-its-own`, the
# start fails on its own once the server ran, and the read of the Session
# waits until it did, so the stop goes out after the start answered. The
# word never sits in the fake's own environment or command line, so only the
# server's processes carry it.
[ "$1" = "--json" ] && shift
state="${FAKE_PREVIEW_STATE}"
marker="$(cat "${state}/marker")"
ended() {
  /bin/kill -TERM -- "-$(cat "${state}/server")"
  while grep -qs "${marker}" /proc/[0-9]*/environ; do sleep 0.05; done
}
failed() {
  echo '{"ok":false,"error":{"code":"browser_preview_failed","message":"The preview stopped."}}' >&2
  exit 70
}
case "$1 $2" in
  "port lease")
    echo '{"ok":true,"result":{"lease":{"leaseId":"lease_fake_preview"}}}'
    ;;
  "session show")
    if [ "${FAKE_PREVIEW_STOP}" = on-its-own ]; then
      until [ -e "${state}/failed" ]; do sleep 0.05; done
      sleep 0.5
    fi
    echo '{"ok":true,"result":{"session":{"id":"session_fake_preview","revision":"4","state":"stopped"}}}'
    ;;
  "session browser")
    MAIA_STORY_MARKER="${marker}" setsid sh -c 'sleep 600 & exec sleep 601' \
      < /dev/null > /dev/null 2>&1 &
    echo "$!" > "${state}/server"
    if [ "${FAKE_PREVIEW_STOP}" = on-its-own ]; then
      until [ "$(grep -ls "${marker}" /proc/[0-9]*/environ | wc -l)" -ge 2 ]; do
        sleep 0.05
      done
      sleep 0.5
      ended
      : > "${state}/failed"
      failed
    fi
    until [ -e "${state}/stopped" ]; do sleep 0.05; done
    failed
    ;;
  "session stop")
    if [ "${FAKE_PREVIEW_STOP}" = late ]; then
      (sleep 5 && ended) < /dev/null > /dev/null 2>&1 &
    else
      ended
    fi
    : > "${state}/stopped"
    echo '{"ok":true,"result":{"command":"session.stop"}}'
    ;;
  *)
    echo '{"ok":false,"error":{"code":"usage","message":"unknown command"}}' >&2
    exit 64
    ;;
esac
