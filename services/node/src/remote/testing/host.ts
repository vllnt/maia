import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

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
    if [ -n "\${MAIA_FAKE_ACTIVE_STATE:-}" ]; then active="$MAIA_FAKE_ACTIVE_STATE"; elif [ -e "$state/$unit.active" ]; then active=active; else active=inactive; fi
    case " $* " in
      *" --value "*) [ "$2" = ActiveState ] && echo "$active" || echo not-found ;;
      *) printf 'ActiveState=%s\\nSubState=running\\nMainPID=%s\\nNRestarts=0\\nUnitFileState=%s\\n' "$active" "$(cat "$state/$unit.mainpid" 2>/dev/null || echo 0)" "$([ -e "$state/$unit.enabled" ] && echo enabled || echo disabled)" ;;
    esac ;;
  daemon-reload) echo "$(readlink "$HOME/.maia/current" 2>/dev/null || echo absent)" >> "$HOME/reload-link.log" ;;
  enable) touch "$state/$1.enabled" ;;
  disable) rm -f "$state/$1.enabled"; [ -n "\${now:-}" ] && rm -f "$state/$1.active" ;;
  is-enabled) [ -e "$state/$1.enabled" ] ;;
  is-active) [ -e "$state/$1.active" ] ;;
  restart|start) touch "$state/$1.active" ;;
  stop) rm -f "$state/$1.active" ;;
  *) : ;;
esac
`;

/** A stand-in for \`loginctl\`: the user lingers unless \`MAIA_FAKE_LINGER\` says otherwise. */
const FAKE_LOGINCTL = `#!/bin/sh
echo "\${MAIA_FAKE_LINGER:-yes}"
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

/** A temporary HOME, by default with the fake systemctl first on PATH. */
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
