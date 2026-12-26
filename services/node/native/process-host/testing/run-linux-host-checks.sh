#!/usr/bin/env bash
# Builds the Linux process host three ways and drives every lifecycle scenario
# against the release and sanitizer builds inside a delegated cgroup.
# Usage: run-linux-host-checks.sh <build-directory>
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
build="${1:?build directory}"
mkdir -p "$build"
# The flaky test quarantine (docs/contributing/testing.mdx#flaky-tests): a
# scenario failure named `<build> <scenario>` in an active entry is reported as
# a warning and left out of the count; an expired entry names nothing here.
# Read first, before minutes of builds; the script uses Node built-ins alone,
# so the Node a CI runner image ships is enough.
repository="$(cd "$here/../../../.." && pwd)"
quarantined="$(node "$repository/scripts/quality/test-policy/test-quarantine.mjs" --active \
  services/node/native/process-host/testing/run-linux-host-checks.sh)"
warnings=(-std=c17 -Wall -Wextra -Werror -Wpedantic -Wconversion -Wsign-conversion
  -Wformat=2 -Wformat-security -Wshadow -Wstrict-prototypes -Wnull-dereference -Wvla -Wcast-qual)
hardening=(-O2 -D_FORTIFY_SOURCE=3 -fstack-protector-strong -fstack-clash-protection
  -ftrivial-auto-var-init=zero -fPIE -pie
  -Wl,-z,relro,-z,now,-z,noexecstack -Wl,--fatal-warnings)
case "$(uname -m)" in
  x86_64) hardening+=(-fcf-protection=full) ;;
  aarch64) hardening+=(-mbranch-protection=standard) ;;
esac
sanitizers=(-std=c17 -O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer)
sources=("$here/common.c" "$here/sha256.c" "$here/linux.c")

cc "${warnings[@]}" "${hardening[@]}" "${sources[@]}" -o "$build/maia-process-host-linux-x64"
cc "${sanitizers[@]}" "${sources[@]}" -o "$build/maia-process-host-sanitized"
echo "kernel: $(uname -r)"
cc "${warnings[@]}" "${hardening[@]}" -pthread "$here/testing/darwin-target.c" -o "$build/target"
cc "${sanitizers[@]}" -DMAIA_FORCE_GROUP_FALLBACK "${sources[@]}" -o "$build/maia-process-host-fallback"
# The output stall limit is 30 s; this build shortens it to 1.5 s, and it waits 200 ms after refusing a
# control connection (compile flags, never environment variables).
cc "${sanitizers[@]}" -DMAIA_TEST_OUTPUT_STALL_MILLISECONDS=1500ULL -DMAIA_TEST_ACCEPT_PAUSE_MILLISECONDS=200U \
  "${sources[@]}" -o "$build/maia-process-host-stall"
cc "${sanitizers[@]}" "$here/common.c" "$here/sha256.c" "$here/testing/linux-host-driver.c" -o "$build/driver"
cc "${sanitizers[@]}" "$here/common.c" "$here/sha256.c" "$here/testing/protocol-fuzz.c" -o "$build/protocol-fuzz"
cc "${sanitizers[@]}" "$here/sha256.c" "$here/testing/sha256-test.c" -o "$build/sha256-test"
cc "${sanitizers[@]}" "$here/common.c" "$here/sha256.c" "$here/testing/outbound-queue-test.c" -o "$build/outbound-queue-test"
cc "${sanitizers[@]}" "$here/common.c" "$here/sha256.c" "$here/testing/private-group-test.c" -o "$build/private-group-test"
for file in "${sources[@]}"; do
  cc "${warnings[@]}" -O1 -fanalyzer -c "$file" -o /dev/null
done
chmod 0700 "$build"/*
"$build/sha256-test"
"$build/private-group-test"
ASAN_OPTIONS=detect_leaks=1:abort_on_error=1 "$build/outbound-queue-test"
# Whether this user's primary group is private, judged here without the C
# parser (the probe's awk rule), and the helper must agree.
user="$(id -un)" gid="$(id -g)"
if u="$user" g="$gid" awk -F: '$3 ~ /^[0-9]+$/ && $3 == ENVIRON["g"] + 0 { n++; if ($1 != ENVIRON["u"] "" || ($4 != "" && $4 != ENVIRON["u"] "")) bad = 1 } END { exit (n == 1 && !bad) ? 0 : 1 }' /etc/group &&
  u="$user" g="$gid" awk -F: '$4 ~ /^[0-9]+$/ && $4 == ENVIRON["g"] + 0 && $1 != ENVIRON["u"] "" { bad = 1 } END { exit bad ? 1 : 0 }' /etc/passwd; then
  private_group=1
else
  private_group=0
fi
if [[ "$("$build/private-group-test" host)" != "$private_group" ]]; then
  echo "FAILED private-group: the helper and the shell rule disagree on this host"
  exit 1
fi
ASAN_OPTIONS=detect_leaks=1:abort_on_error=1 "$build/protocol-fuzz" 200000

# A delegated cgroup for each run: a user unit where a user manager runs (a
# developer machine or the VPS), otherwise a system unit owned by this user
# (CI runners have passwordless sudo but no user manager).
if systemctl --user show-environment > /dev/null 2>&1; then
  delegate=(systemd-run --user --quiet --wait --collect --pipe)
else
  delegate=(sudo systemd-run --quiet --wait --collect --pipe "--uid=$(id -u)" "--gid=$(id -g)")
fi

# Hard containment needs Landlock signal scoping (ABI 6, Linux 6.12). On an
# older kernel the helper must refuse every launch, and that is what runs.
abi="$("$build/driver" landlock-abi)"
# The helper's probe mode must agree with the driver, and only the exact
# argument takes it: a plain launch or an extra argument never prints an ABI.
for helper in maia-process-host-linux-x64 maia-process-host-sanitized; do
  if [[ "$("$build/$helper" --landlock-abi)" != "$abi" ]]; then
    echo "FAILED landlock-abi: $helper disagrees with the driver"
    exit 1
  fi
  for arguments in "" "--landlock-abi extra" "extra --landlock-abi" "--landlock-abi="; do
    # shellcheck disable=SC2086
    if "$build/$helper" $arguments < /dev/null 2> /dev/null | grep -Eq "^[0-9]+$"; then
      echo "FAILED landlock-abi: $helper took the probe path for [$arguments]"
      exit 1
    fi
  done
done
if ((abi >= 6)); then
  scenarios=(exit burst burst-small-chunks descriptors terminate control-eof
    memory cpu wall processes malformed helper-death replaced exec-failed
    breakout read-denial
    read-denial-invalid read-denial-unnormalized read-denial-shared neighbors
    input-closed input-burst threads no-delegation bubblewrap-refused
    vendor-sandbox
    vendor-scoped vendor-limits vendor-limits-ended-early
    vendor-limits-files vendor-invalid
    vendor-denials
    group-writable-binary group-writable-script group-writable-world
    burst-held burst-held-stderr burst-flood terminate-blocked
    detach-reattach detach-write-failure detach-exit detach-refuse detach-pipelined
    detach-partial detach-reset detach-replay-reset detach-replay-chunks
    detach-replay-tail detach-replay-bound detach-replay-flood detach-replay-classic detach-probe
    detach-expiry detach-before-start detach-breakout
    lease-minimum lease-maximum lease-length lease-long lease-twice lease-after-start)
else
  echo "Landlock ABI $abi: checking that the helper refuses to launch (lifecycle scenarios need Linux 6.12 or later)"
  scenarios=(landlock-refused)
fi
# A person's Terminal (tier 4) runs without Landlock, so on every kernel.
scenarios+=(terminal-shell terminal-program terminal-tier-refused terminal-control-eof
  terminal-signals terminal-signal-members terminal-stale-group terminal-operation-after-end
  terminal-close-after-dropped terminal-output-pause terminal-exit-closed-pipe terminal-stray-slave
  terminal-exit-burst terminal-exit-burst-large terminal-detach)
failures=0
# The fallback build takes the pre-6.9 signal path (see linux.c) on any kernel.
fallback_scenarios=(terminal-signals terminal-signal-members terminal-stale-group)
# The stall build checks the 1.5 s limit. A person's Terminal never fails on a
# stall, whatever the kernel; the tree scenarios are Landlock-gated.
stall_scenarios=(terminal-output-pause)
if ((abi >= 6)); then
  stall_scenarios+=(stall-flood stall-slow detach-stall detach-squat)
fi
for helper in maia-process-host-linux-x64 maia-process-host-sanitized maia-process-host-fallback maia-process-host-stall; do
  run_scenarios=("${scenarios[@]}")
  if [[ $helper == maia-process-host-fallback ]]; then
    run_scenarios=("${fallback_scenarios[@]}")
  elif [[ $helper == maia-process-host-stall ]]; then
    run_scenarios=("${stall_scenarios[@]}")
  fi
  for scenario in "${run_scenarios[@]}"; do
    work="$(mktemp -d "$build/work.XXXXXX")"
    reports="$work/sanitizer"
    # no-delegation runs the driver where it was started: a cgroup this user
    # does not own, so the helper must refuse before it creates anything.
    runner=("${delegate[@]}" -p Delegate=yes -p DelegateSubgroup=driver
      "--setenv=ASAN_OPTIONS=detect_leaks=1:abort_on_error=1:log_path=$reports"
      "--setenv=DRIVER_PRIVATE_GROUP=$private_group")
    if [[ $scenario == no-delegation ]]; then
      runner=(env "ASAN_OPTIONS=detect_leaks=1:abort_on_error=1:log_path=$reports")
    fi
    # The build that forces the leader-only signal path says so to the driver.
    if [[ $helper == maia-process-host-fallback ]]; then
      runner+=("--setenv=DRIVER_FORCE_FALLBACK=1")
    fi
    if ! "${runner[@]}" \
      "$build/driver" "$build/$helper" "$build/target" "$scenario" "$work" \
      > "$work/output" 2>&1; then
      if grep -Fxq -- "$helper $scenario" <<< "$quarantined"; then
        echo "QUARANTINED $helper $scenario:"; cat "$work/output"
        echo "::warning title=Quarantined test failed::$helper $scenario failed; its entry in scripts/quality/test-policy/test-quarantine.json keeps it out of the count"
      else
        echo "FAILED $helper $scenario:"; cat "$work/output"
        echo "::error title=FAILED $helper $scenario::the scenario failed; its output is above"
        failures=$((failures + 1))
      fi
    else
      cat "$work/output"
    fi
    if compgen -G "$reports*" > /dev/null; then
      echo "SANITIZER REPORT $helper $scenario:"; cat "$reports"*
      failures=$((failures + 1))
    fi
  done
done
echo "failures: $failures"
exit $((failures == 0 ? 0 : 1))
