#!/usr/bin/env bash
# ZU0 spike (a): can a process-host helper outlive a Node restart, and is it
# reaped correctly? Two unit layouts, each with the real helper and a stand-in
# "Node" (the driver in `hold` mode):
#   single  one unit, KillMode=process, Delegate, DelegateSubgroup=node (the D-196 premise)
#   sibling helper and holder in their own unit; the "Node" is a separate unit
# Usage: spike-a.sh <build-directory with: driver helper target>
# Transient `systemd-run --user` units, isolated runtime files; it never touches
# a real Maia Node and removes its units and files on exit. No sudo.
set -euo pipefail
build="${1:?build directory (driver, helper, target)}"
# A random run ID names every unit and directory, so a stale or foreign unit never matches.
id=$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')
run="maia-zu0-$id"
base="${XDG_RUNTIME_DIR:?needs a user manager}/maia-zu0-spike-a-$id"
mkdir -m 700 "$base"
units=()
# Fails unless no unit of this name exists, then records it and creates it.
create_unit() { # create_unit <unit> <systemd-run arguments...>
  local unit=$1; shift
  [[ $(systemctl --user show -p LoadState --value "$unit.service") == not-found ]] \
    || { echo "FAIL: unit $unit already exists"; exit 1; }
  # Recorded before systemd-run runs, so an interrupt during creation still cleans the unit up.
  units+=("$unit")
  systemd-run --user --quiet --unit="$unit" --collect "$@"
}
# True once the unit is inactive and its cgroup is gone, i.e. no process of it is left.
gone() {
  [[ $(systemctl --user show -p ActiveState --value "$1.service") =~ ^(inactive|failed)$ ]] \
    && [[ -z $(systemctl --user show -p ControlGroup --value "$1.service") ]]
}
# Stops the units and keeps the control files, and fails, unless every unit is confirmed gone.
cleanup() {
  trap '' INT TERM
  local u left=()
  for u in "${units[@]:-}"; do
    [[ -n $u ]] || continue
    [[ -d $base/$u ]] && echo stop > "$base/$u/stop" || true
  done
  sleep 1
  for u in "${units[@]:-}"; do
    [[ -n $u ]] || continue
    systemctl --user stop "$u.service" 2> /dev/null || true
    for _ in $(seq 1 100); do gone "$u" && break; sleep 0.1; done
    gone "$u" || left+=("$u")
    systemctl --user reset-failed "$u.service" 2> /dev/null || true
  done
  if ((${#left[@]})); then
    echo "FAIL: still running, control files kept in $base: ${left[*]}" >&2
    exit 1
  fi
  rm -rf "$base"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The unit's own cgroup directory, or a failure when it has none (never the cgroup root).
cgroup_of() {
  local group
  group=$(systemctl --user show -p ControlGroup --value "$1.service")
  [[ $group == /*/"$1.service" ]] || return 1
  echo "/sys/fs/cgroup$group"
}
# pid, start time, cgroup (relative to the unit) and command of every process in the unit's cgroup tree.
snapshot() {
  local unit=$1 dir pid
  dir=$(cgroup_of "$unit") || return 0
  while read -r pid; do
    [[ -r /proc/$pid/stat ]] || continue
    printf '%s %s %s %s\n' "$pid" "$(awk '{print $22}' "/proc/$pid/stat")" \
      "$(sed -E "s#^0::.*/$unit\.service##" "/proc/$pid/cgroup")" "$(cat "/proc/$pid/comm")"
  done < <(find "$dir" -name cgroup.procs -exec cat {} + 2> /dev/null | sort -n) | sort -n
}
# pid and start time of the helper and target processes only (the survivors a restart must keep).
survivors() { snapshot "$1" | awk '$4 == "helper" || $4 == "target" {print $1, $2, $4}'; }
# start_hold <unit> <KillMode>: the driver launches one `tree` target and hands the pipes to a holder.
start_hold() {
  local unit=$1 kill=$2
  mkdir -m 700 "$base/$unit"
  create_unit "$unit" \
    -p "KillMode=$kill" -p Delegate=yes -p DelegateSubgroup=node -p Restart=no \
    "$build/driver" hold "$build/helper" "$build/target" "$base/$unit"
  for _ in $(seq 1 100); do [[ -s $base/$unit/state && -s $base/$unit/pids ]] && return 0; sleep 0.1; done
  echo "FAIL: $unit did not start its tree"; exit 1
}
start_idle() { # a stand-in Node that only exists
  create_unit "$1" -p KillMode=process -p Restart=no sleep 3600
}
state() { sed -n "s/^$2=//p" "$base/$1/state"; }
alive() { [[ -r /proc/$1/stat ]] && [[ $(awk '{print $3}' "/proc/$1/stat") != Z ]]; }
trees() {
  local dir
  dir=$(cgroup_of "$1") || { echo 0; return; }
  find "$dir" -maxdepth 1 -name 'maia-tree-*' 2> /dev/null | wc -l
}
tree_alive() { local n=0 p; while read -r p; do alive "$p" && n=$((n + 1)); done < "$base/$1/pids"; echo "$n"; }
wait_holder() { for _ in $(seq 1 100); do [[ -s $base/$1/holder.log ]] && break; sleep 0.1; done; sed 's/^/  holder.log: /' "$base/$1/holder.log" 2> /dev/null || echo "  holder.log: (none)"; }
settle() { sleep 1; }

echo "kernel $(uname -r); $(systemctl --version | head -1); Landlock ABI $("$build/driver" landlock-abi)"

echo; echo "=== single unit, KillMode=process (the D-196 premise) ==="
echo "-- S1: restart the unit while the helper is live"
start_hold ${run}-s1 process
u=$(cgroup_of ${run}-s1)
before_control=$(cat "$u/cgroup.subtree_control")
echo "  before: subtree_control=[$before_control]"
snapshot ${run}-s1 | sed 's/^/  before  /'
survivors ${run}-s1 > "$base/s1.before"
old=$(systemctl --user show -p MainPID --value ${run}-s1.service)
systemctl --user restart ${run}-s1.service; settle; sleep 2
after_read=ok
after_control=$(cat "$u/cgroup.subtree_control" 2> /dev/null) || after_read=failed
echo "  after:  subtree_control=[$after_control]$([[ $after_read == ok ]] || echo ' (read failed)')"
snapshot ${run}-s1 | sed 's/^/  after   /'
holder_log=$(wait_holder ${run}-s1)
echo "$holder_log"
echo "  tree processes still alive: $(tree_alive ${run}-s1)"
survivors ${run}-s1 > "$base/s1.after"
if [[ -s $base/s1.before ]] && diff -q "$base/s1.before" "$base/s1.after" > /dev/null; then
  echo "S1 RESULT: yes - the helper and target keep pid and start time"
elif [[ $after_read == ok && -n $before_control && $before_control != "$after_control" && $holder_log == *"failed=1"* && $holder_log == *"failure=containment_lost"* ]]; then
  echo "S1 RESULT: NO - systemd kept the processes (KillMode=process) but changed the unit's cgroup.subtree_control on restart; the helper reported containment_lost"
else
  echo "S1 RESULT: NO - the helper and target differ before and after the restart; cause not determined (controllers before [$before_control], after [$after_control], after-read $after_read)"
fi
echo "-- S2: stop (not restart) the unit while the helper is live"
start_hold ${run}-s2 process
systemctl --user stop ${run}-s2.service; settle
echo "  unit: $(systemctl --user is-active ${run}-s2.service || true); processes remaining:"
snapshot ${run}-s2 | sed 's/^/    /' || true
echo "  tree processes alive: $(tree_alive ${run}-s2)"

echo "-- S3: the helper dies (SIGKILL) while the stand-in Node still runs (Node gone is not exercised); does the reaper end and remove the tree?"
start_hold ${run}-s3 process
kill -KILL "$(state ${run}-s3 helper)"
for _ in $(seq 1 100); do [[ $(tree_alive ${run}-s3) -eq 0 && $(trees ${run}-s3) -eq 0 ]] && break; sleep 0.1; done
echo "  tree processes alive: $(tree_alive ${run}-s3); tree cgroups left: $(trees ${run}-s3)"
[[ $(tree_alive ${run}-s3) -eq 0 && $(trees ${run}-s3) -eq 0 ]] && echo "S3 RESULT: yes - the reaper killed the tree and removed its cgroup" || echo "S3 RESULT: NO"

echo; echo "=== sibling units: helper+holder in one unit, the stand-in Node in another ==="
echo "-- B1: restart the Node unit while the helper unit is live"
start_hold ${run}-h1 control-group
start_idle ${run}-n1
snapshot ${run}-h1 > "$base/h1.before"
systemctl --user restart ${run}-n1.service; settle; sleep 2
snapshot ${run}-h1 > "$base/h1.after"
if diff -q "$base/h1.before" "$base/h1.after" > /dev/null && [[ -n $(cat "$base/h1.before") ]]; then
  echo "  helper unit unchanged: $(wc -l < "$base/h1.after") processes keep pid, start time and cgroup"
  echo "B1 RESULT: yes"
else
  echo "B1 RESULT: NO"; diff "$base/h1.before" "$base/h1.after" || true
fi
echo "-- B2: ask the holder to terminate the tree over the control channel (the normal end)"
echo stop > "$base/${run}-h1/stop"; wait_holder ${run}-h1; settle
echo "  tree processes alive: $(tree_alive ${run}-h1); tree cgroups left: $(trees ${run}-h1)"
echo "-- B3: the helper dies (SIGKILL) while the stand-in Node still runs (Node gone is not exercised); does the reaper end and remove the tree?"
start_hold ${run}-h2 control-group
kill -KILL "$(state ${run}-h2 helper)"
for _ in $(seq 1 100); do [[ $(tree_alive ${run}-h2) -eq 0 && $(trees ${run}-h2) -eq 0 ]] && break; sleep 0.1; done
echo "  tree processes alive: $(tree_alive ${run}-h2); tree cgroups left: $(trees ${run}-h2)"
[[ $(tree_alive ${run}-h2) -eq 0 && $(trees ${run}-h2) -eq 0 ]] && echo "B3 RESULT: yes - the reaper killed the tree and removed its cgroup" || echo "B3 RESULT: NO"
echo "-- B4: stop the helper unit while a helper is live (an explicit drain/stop)"
start_hold ${run}-h3 control-group
systemctl --user stop ${run}-h3.service; settle
echo "  unit: $(systemctl --user is-active ${run}-h3.service || true); tree processes alive: $(tree_alive ${run}-h3)"
