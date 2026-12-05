import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Deferred, Effect, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";

import {
  makeTemporaryDirectory,
  type TemporaryDirectory,
} from "../../../../../scripts/lib/temporary-directory.mjs";
import { builtNodeHomeEnvironment } from "../../testing/built-node-environment.js";

const NODE_BIN = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);

export const BRIDGE_TEST_PROFILE = "bridge-test";

/**
 * A short root: the Node's Unix socket path must stay under 100 bytes. Its
 * `remove`, exit, SIGINT and SIGTERM remove it.
 */
export const makeNodeRoot = (): TemporaryDirectory =>
  makeTemporaryDirectory(join("/tmp", "maia-bridge-"));

/** The built Node's test mode, confined to `root` (HOME, runtime and state). */
export const nodeTestEnvironment = (root: string) => ({
  ...builtNodeHomeEnvironment(join(root, "maia-home")),
  ["HOME"]: root,
  ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
  ["MAIA_NODE_TEST_RUNTIME_ROOT"]: root,
  ["MAIA_TEST_MODE"]: "1",
  ["PATH"]: `${dirname(process.execPath)}:/usr/bin:/bin`,
  ["TMPDIR"]: root,
  ["XDG_STATE_HOME"]: join(root, "state"),
});

export const builtNodeCommand = (
  root: string,
  argv: readonly string[],
  stdin: "ignore" | "pipe" = "pipe",
): ChildProcess.Command =>
  ChildProcess.make(process.execPath, [NODE_BIN, ...argv], {
    cwd: root,
    env: nodeTestEnvironment(root),
    extendEnv: false,
    forceKillAfter: "2 seconds",
    stderr: "pipe",
    stdin,
    stdout: "pipe",
  });

const exitedEarly = (exitCode: Effect.Effect<unknown, unknown>) =>
  exitCode.pipe(
    Effect.flatMap(() =>
      Effect.die(new Error("The built Node exited before readiness.")),
    ),
  );

/** Starts the built Node for the bridge test profile and waits for readiness. */
export const startBridgeTestNode = (root: string) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<true>();
    const handle = yield* builtNodeCommand(
      root,
      ["--desktop", "--profile", BRIDGE_TEST_PROFILE, "--json"],
      "ignore",
    );
    yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.runForEach((text) =>
        text.includes('"lifecycle":"ready"')
          ? Deferred.succeed(ready, true)
          : Effect.void,
      ),
      Effect.forkScoped,
    );
    yield* handle.stderr.pipe(Stream.runDrain, Effect.forkScoped);
    yield* Deferred.await(ready).pipe(
      Effect.raceFirst(exitedEarly(handle.exitCode)),
      Effect.timeout("15 seconds"),
    );
    return handle;
  });
