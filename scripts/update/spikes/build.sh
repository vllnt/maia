#!/usr/bin/env bash
# Builds the ZU0 spike binaries into <directory>: the real Linux process host,
# the host driver with the spike modes, and the two targets.
# Usage: build.sh <directory>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
host="$here/../../../services/node/native/process-host"
out="${1:?output directory}"
mkdir -p "$out"
cc -std=c17 -O2 "$host/common.c" "$host/sha256.c" "$host/linux.c" -o "$out/helper"
cc -std=c17 -O1 -g -Wall -Wextra -Wno-format-truncation -fsanitize=address,undefined \
  "$host/common.c" "$host/sha256.c" "$here/spike-driver.c" -o "$out/driver"
cc -std=c17 -O2 -Wall "$host/testing/darwin-target.c" -pthread -o "$out/target"
cc -std=c17 -O1 -Wall -Wextra "$here/spike-target.c" -o "$out/spike-target"
