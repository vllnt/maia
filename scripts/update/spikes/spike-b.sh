#!/usr/bin/env bash
# ZU0 spike (b): can a contained target connect() to a helper control socket?
# Runs spike-target through the real helper in three containment modes, with an
# uncontained control. Transient `systemd-run --user` unit, isolated files.
# Usage: spike-b.sh <build-directory from build.sh>
set -euo pipefail
build="${1:?build directory}"
id=$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')
work="${XDG_RUNTIME_DIR:?needs a user manager}/maia-zu0-spike-b-$id"
unit="maia-zu0-b-$id"
mkdir -m 700 "$work"
# Stops this run's unit and waits until it and its processes are gone, also after an interrupt.
# It keeps the files and fails when the unit does not end.
cleanup() {
  trap '' INT TERM
  systemctl --user stop "$unit.service" 2> /dev/null || true
  local ended=0
  for _ in $(seq 1 100); do
    if [[ $(systemctl --user show -p ActiveState --value "$unit.service") =~ ^(inactive|failed)$ ]] \
      && [[ -z $(systemctl --user show -p ControlGroup --value "$unit.service") ]]; then
      ended=1
      break
    fi
    sleep 0.1
  done
  systemctl --user reset-failed "$unit.service" 2> /dev/null || true
  if ((ended == 0)); then
    echo "FAIL: $unit is still running, control files kept in $work" >&2
    exit 1
  fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
echo "kernel $(uname -r); Landlock ABI $("$build/driver" landlock-abi) (hard containment needs 6)"
echo "== control: the same two connects from an uncontained process"
python3 -I - "$work" "$build" << 'PY'
import os, socket, subprocess, sys
work, build = sys.argv[1], sys.argv[2]
path = work + "/control.sock"
name = "maia-zu0-control-" + os.path.basename(work)
a = socket.socket(socket.AF_UNIX); a.bind(path); os.chmod(path, 0o600); a.listen(4)
b = socket.socket(socket.AF_UNIX); b.bind("\0" + name); b.listen(4)
print(subprocess.run([build + "/spike-target", "connect", path, name],
                     capture_output=True, text=True).stdout, end="")
PY
rm -f "$work/control.sock"
for mode in maia vendor-sandbox maia-denied; do
  echo "== contained, filesystem mode: $mode"
  systemd-run --user --quiet --unit="$unit" --wait --collect --pipe -p Delegate=yes -p DelegateSubgroup=driver \
    --setenv=ASAN_OPTIONS=detect_leaks=1:abort_on_error=1 \
    "$build/driver" connect "$build/helper" "$build/spike-target" "$work" "$mode"
done
