#!/usr/bin/env bash
# Builds the Linux process host three ways and drives every lifecycle scenario
# against the release and sanitizer builds inside a delegated cgroup.
# Usage: run-linux-host-checks.sh <build-directory>
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
build="${1:?build directory}"
mkdir -p "$build"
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
cc "${warnings[@]}" "${hardening[@]}" -pthread "$here/testing/darwin-target.c" -o "$build/target"
cc "${sanitizers[@]}" "$here/common.c" "$here/sha256.c" "$here/testing/linux-host-driver.c" -o "$build/driver"
cc "${sanitizers[@]}" "$here/common.c" "$here/sha256.c" "$here/testing/protocol-fuzz.c" -o "$build/protocol-fuzz"
cc "${sanitizers[@]}" "$here/sha256.c" "$here/testing/sha256-test.c" -o "$build/sha256-test"
cc "${sanitizers[@]}" "$here/common.c" "$here/sha256.c" "$here/testing/private-group-test.c" -o "$build/private-group-test"
for file in "${sources[@]}"; do
  cc "${warnings[@]}" -O1 -fanalyzer -c "$file" -o /dev/null
done
chmod 0700 "$build"/*
"$build/sha256-test"
"$build/private-group-test"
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
if ((abi >= 6)); then
  scenarios=(exit burst burst-small-chunks descriptors terminate control-eof
    memory cpu wall processes malformed helper-death replaced exec-failed
    breakout read-denial
    read-denial-invalid read-denial-unnormalized read-denial-shared neighbors
    input-closed threads no-delegation bubblewrap-refused vendor-sandbox
    vendor-scoped vendor-limits vendor-invalid vendor-denials
    group-writable-binary group-writable-script group-writable-world)
else
  echo "Landlock ABI $abi: checking that the helper refuses to launch (lifecycle scenarios need Linux 6.12 or later)"
  scenarios=(landlock-refused)
fi
failures=0
for helper in maia-process-host-linux-x64 maia-process-host-sanitized; do
  for scenario in "${scenarios[@]}"; do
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
    if ! "${runner[@]}" \
      "$build/driver" "$build/$helper" "$build/target" "$scenario" "$work" \
      > "$work/output" 2>&1; then
      echo "FAILED $helper $scenario:"; cat "$work/output"
      failures=$((failures + 1))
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
