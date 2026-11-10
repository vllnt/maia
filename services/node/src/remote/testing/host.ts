import { deepEqual } from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Effect, Layer } from "effect";

import { localRemoteCommand } from "../command/index.js";

/**
 * A stand-in for `systemctl --user` (an OS facility): it records each call
 * in `$HOME/systemctl.log` and keeps enabled and active units as files.
 * `MAIA_FAKE_SYSTEMD_DOWN` makes it answer like an unreachable user manager,
 * and `MAIA_FAKE_FAIL=<command>` fails that one command, printing
 * `MAIA_FAKE_DETAIL` after its message. A reload also records the release the
 * `current` link names, in `$HOME/reload-link.log`.
 */
const FAKE_SYSTEMCTL = `#!/bin/sh
state="$HOME/.fake-systemd"
mkdir -p "$state"
printf '%s\\n' "$*" >> "$HOME/systemctl.log"
[ -z "\${MAIA_FAKE_SYSTEMD_DOWN:-}" ] || { echo "Failed to connect to bus" >&2; exit 1; }
[ "$1" = --user ] && shift
command="$1"; shift
[ "$1" = --quiet ] && shift
[ "$1" = --now ] && { now=1; shift; }
[ "\${MAIA_FAKE_FAIL:-}" != "$command" ] || { echo "Failed to $command \${MAIA_FAKE_DETAIL:-}" >&2; exit 1; }
case "$command" in
  show)
    for unit; do :; done
    if [ -e "$state/$unit.stopped" ]; then active=inactive; elif [ -n "\${MAIA_FAKE_ACTIVE_STATE:-}" ]; then active="$MAIA_FAKE_ACTIVE_STATE"; elif [ -e "$state/$unit.active" ]; then active=active; else active=inactive; fi
    case " $* " in
      *" --value "*) [ "$2" = ActiveState ] && echo "$active" || echo not-found ;;
      *) printf 'ActiveState=%s\\nSubState=running\\nMainPID=%s\\nNRestarts=0\\nUnitFileState=%s\\n' "$active" "$(cat "$state/$unit.mainpid" 2>/dev/null || echo 0)" "$([ -e "$state/$unit.enabled" ] && echo enabled || echo disabled)" ;;
    esac ;;
  daemon-reload) echo "$(readlink "$HOME/.maia/current" 2>/dev/null || echo absent)" >> "$HOME/reload-link.log" ;;
  enable) touch "$state/$1.enabled" ;;
  disable) rm -f "$state/$1.enabled"; [ -n "\${now:-}" ] && rm -f "$state/$1.active" ;;
  is-enabled) [ -e "$state/$1.enabled" ] ;;
  is-active) [ -e "$state/$1.active" ] ;;
  restart|start) rm -f "$state/$1.stopped"; touch "$state/$1.active" ;;
  stop) [ -z "\${MAIA_FAKE_ON_STOP:-}" ] || sh -c "$MAIA_FAKE_ON_STOP"; rm -f "$state/$1.active"; [ -n "\${MAIA_FAKE_STOP_NOOP:-}" ] || touch "$state/$1.stopped" ;;
  *) : ;;
esac
`;

/** A stand-in for \`loginctl\`: the user lingers unless \`MAIA_FAKE_LINGER\` says otherwise. */
const FAKE_LOGINCTL = `#!/bin/sh
echo "\${MAIA_FAKE_LINGER:-yes}"
`;

/**
 * A stand-in for the host's resource readings: `awk` over `/proc/meminfo` or
 * `/proc/loadavg` reads a calm host (75% memory free, load 0.1), so an
 * update's resource check never defers a test because the test machine is
 * busy. `MAIA_FAKE_LOAD` sets the 1-minute load. Every other `awk` call runs
 * the real one.
 */
const FAKE_AWK = `#!/bin/sh
live=
for argument; do case "$argument" in /proc/meminfo|/proc/loadavg) live="$argument" ;; esac; done
[ -n "$live" ] || exec /usr/bin/awk "$@"
count=$#
for argument; do [ "$argument" = "$live" ] || set -- "$@" "$argument"; done
shift "$count"
case "$live" in
  /proc/meminfo) printf 'MemTotal: 16000000 kB\\nMemAvailable: 12000000 kB\\n' ;;
  *) printf '%s 0.10 0.10 1/100 1\\n' "\${MAIA_FAKE_LOAD:-0.10}" ;;
esac | /usr/bin/awk "$@"
`;

/**
 * The Node socket path bound keeps install roots short; macOS temporary
 * directories are too long, so tests use /tmp.
 */
const SHORT_TEMPORARY_ROOT = "/tmp";

export type TestHome = {
  readonly environment: Readonly<Record<string, string>>;
  readonly home: string;
};

/**
 * A temporary HOME with the calm resource readings, and by default the fake
 * systemctl, first on PATH.
 */
export const makeTestHome = async (
  options: { readonly fakeSystemctl?: boolean } = {},
): Promise<TestHome> => {
  const home = await mkdtemp(join(SHORT_TEMPORARY_ROOT, "maia-remote-"));
  const bin = join(home, "bin");
  await mkdir(bin);
  if (options.fakeSystemctl ?? true) {
    await writeFile(join(bin, "systemctl"), FAKE_SYSTEMCTL);
    await chmod(join(bin, "systemctl"), 0o755);
    await writeFile(join(bin, "loginctl"), FAKE_LOGINCTL);
    await chmod(join(bin, "loginctl"), 0o755);
  }
  await writeFile(join(bin, "awk"), FAKE_AWK);
  await chmod(join(bin, "awk"), 0o755);
  return {
    environment: {
      ["HOME"]: home,
      ["LC_ALL"]: "C",
      ["PATH"]: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      ["TMPDIR"]: home,
    },
    home,
  };
};

export const removeTestHome = (home: TestHome): Promise<void> =>
  rm(home.home, { force: true, recursive: true });

export const platformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

/** Runs remote steps locally in the test HOME, through the real bootstrap. */
export const localHostLayer = (home: TestHome) =>
  localRemoteCommand(home.environment).pipe(Layer.provideMerge(platformLayer));

export const runLocal = <TValue, TError>(
  home: TestHome,
  effect: Effect.Effect<
    TValue,
    TError,
    Layer.Success<ReturnType<typeof localHostLayer>>
  >,
): Promise<TValue> =>
  Effect.runPromise(effect.pipe(Effect.provide(localHostLayer(home))));

/**
 * A migrated database (schema version 81) in the Node's state directory under
 * `workingDirectory`. The returned check proves the database has the same
 * bytes, the same version and no neighbours, and removes the directory.
 */
export const guardDatabase = async (
  workingDirectory: string,
): Promise<() => Promise<void>> => {
  const directory = join(workingDirectory, "state", "maia", "state", "guard");
  const path = join(directory, "maia.sqlite");
  await mkdir(directory, { recursive: true });
  const created = new DatabaseSync(path);
  created.exec("PRAGMA user_version = 81; CREATE TABLE notes (value TEXT)");
  created.close();
  const before = await readFile(path);
  return async () => {
    deepEqual(await readFile(path), before);
    deepEqual(await readdir(directory), ["maia.sqlite"]);
    await rm(directory, { force: true, recursive: true });
  };
};
