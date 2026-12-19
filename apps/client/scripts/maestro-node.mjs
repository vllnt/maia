/** Starts a loopback seeded Maia Node, runs Maestro (or `-- <cmd>`), and tears down. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { clearInterval, setInterval } from "node:timers";
import { pathToFileURL } from "node:url";

const ROOT = join(import.meta.dirname, "../../..");
const NODE_BIN = join(ROOT, "services/node/dist/bin/maia-node.mjs");
if (!existsSync(NODE_BIN)) throw new Error("Build @maiaos/node first.");
/**
 * @typedef {import("node:child_process").ChildProcess} ChildProcess
 * @typedef {{ close: () => Promise<void>; origin: string; stats: unknown }} RelayTap
 * @typedef {{ code: string; node: { client: { status: (options: { readonly messageId: string }) => Promise<unknown> }; exited: () => Promise<void>; root: string; stop: () => Promise<void> }; tap: RelayTap }} SeededNode
 * @typedef {{ arguments_: readonly string[]; command: string; custom: boolean; expectedTurns: number; verifyRelay: boolean }} Target
 * @typedef {{ BOOT_MAESTRO_ENV: NodeJS.ProcessEnv; SEEDED_MAESTRO_ENV: { readonly MAIA_EXPECT_REPLY: string; readonly MAIA_SEND_TEXT: string; readonly MAIA_SESSION_TITLE: string }; parseSeededMaestroCommand: (argv: readonly string[], script: string) => Target; spawnSeededCommand: (target: Target, environment: NodeJS.ProcessEnv, onChild: (child: ChildProcess) => void) => Promise<number>; fenceCauseOf: (root: string) => Promise<string>; watchExit: (exited: () => Promise<void>, onExit: () => void) => Promise<unknown>; hostReading: (status: (options: { readonly messageId: string }) => Promise<unknown>, messageId: string) => Promise<string>; startSeededMobileNode: (title: string) => Promise<SeededNode>; verifySeededRelay: (stats: unknown, expectedTurns: number) => { ok: boolean; summary: string } }} RelayHarness
 */
const harness = /** @type {RelayHarness} */ (
  await import(pathToFileURL(join(ROOT, "apps/web/e2e/relay-tap.ts")).href)
);
const target = harness.parseSeededMaestroCommand(
  process.argv.slice(2),
  join(import.meta.dirname, "maestro.sh"),
);
/** @type {{ child?: ChildProcess; heartbeat?: NodeJS.Timeout; nodeExited: boolean; seeded?: SeededNode; signaled: boolean; stopped?: Promise<unknown> }} */
const state = { nodeExited: false, signaled: false };
// Caches the stop once the seeded Node exists, not before, so a signal
// during seeding still stops the Node that seeding returns.
const stopAll = () => {
  clearInterval(state.heartbeat);
  if (!state.seeded) return Promise.resolve();
  return (state.stopped ??= Promise.all([
    state.seeded.tap.close(),
    state.seeded.node.stop(),
  ]).catch(Boolean));
};
/** @param {NodeJS.ProcessEnv} environment */
const runChild = (environment) =>
  harness.spawnSeededCommand(target, environment, (child) => {
    state.child = child;
  });
/**
 * A Node that exits on its own, with the flows still running, ends the
 * heartbeat and says when, once; an orderly stop prints nothing here.
 * @param {SeededNode} seeded
 * @param {number} started
 */
const watchNodeExit = (seeded, started) => {
  void harness.watchExit(
    () => seeded.node.exited(),
    () => {
      state.nodeExited = true;
      clearInterval(state.heartbeat);
      if (state.stopped) return;
      const seconds = Math.round((Date.now() - started) / 1000);
      process.stdout.write(
        `maestro-node.mjs: seeded Node exited at ${String(seconds)}s\n`,
      );
    },
  );
};
/** @param {"SIGINT" | "SIGTERM"} signal */
const onSignal = (signal) => {
  state.signaled = true;
  state.child?.kill(signal);
  if (state.seeded) {
    const relay = harness.verifySeededRelay(
      state.seeded.tap.stats,
      target.expectedTurns,
    );
    process.stderr.write(`maestro-node.mjs: ${signal} (${relay.summary})\n`);
  }
  void stopAll().finally(() => {
    process.exitCode = signal === "SIGINT" ? 130 : 143;
  });
};
// Held until the cleanup below, not once: a once handler leaves on entry,
// and the temporary-directory handler would then end the process before the
// stop finishes.
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);
try {
  // Run boot-not-paired before minting the 10-minute pairing code so cold boots never expire it.
  const bootStatus = target.custom
    ? 0
    : await runChild({ ...process.env, ...harness.BOOT_MAESTRO_ENV });
  if (!state.signaled) {
    const minted = await harness.startSeededMobileNode(
      harness.SEEDED_MAESTRO_ENV.MAIA_SESSION_TITLE,
    );
    state.seeded = minted;
    if (process.env.CI) process.stdout.write(`::add-mask::${minted.code}\n`);
  }
  // A signal during seeding skips the flows; the cleanup below stops the Node.
  const seeded = state.signaled ? undefined : state.seeded;
  if (seeded) {
    // A step timeout kills this process before its last line, so the relay
    // line also goes out every minute while the flows run, with the host's
    // load, one node.status probe sent to the Node directly, and why the
    // Node first fenced a process tree, from its own log.
    const started = Date.now();
    let beats = 0;
    let probing = false;
    state.heartbeat = setInterval(() => {
      if (probing) return;
      probing = true;
      beats += 1;
      const relay = harness.verifySeededRelay(
        seeded.tap.stats,
        target.expectedTurns,
      );
      const seconds = Math.round((Date.now() - started) / 1000);
      void Promise.all([
        harness.hostReading(
          (options) => seeded.node.client.status(options),
          `heartbeat_${String(beats)}`,
        ),
        harness.fenceCauseOf(seeded.node.root),
      ])
        .then(([host, cause]) => {
          if (state.stopped || state.nodeExited) return;
          process.stdout.write(
            `maestro-node.mjs: relay at ${String(seconds)}s (${relay.summary}) ${host} fence=${cause}\n`,
          );
        })
        .catch(Boolean)
        .finally(() => {
          probing = false;
        });
    }, 60_000);
    watchNodeExit(seeded, started);
    const pairedStatus = await runChild({
      ...process.env,
      ...harness.SEEDED_MAESTRO_ENV,
      ["MAIA_NODE_URL"]: seeded.tap.origin,
      ["MAIA_PAIR_CODE"]: seeded.code,
      ...(target.custom ? {} : { ["MAIA_SKIP_BOOT"]: "1" }),
    });
    const status = bootStatus === 0 ? pairedStatus : bootStatus;
    const relay = harness.verifySeededRelay(
      seeded.tap.stats,
      target.expectedTurns,
    );
    const failed = status === 0 && target.verifyRelay && !relay.ok;
    // After a signal, its own summary and exit code stand.
    if (!state.signaled) {
      (failed ? process.stderr : process.stdout).write(
        `maestro-node.mjs: ${failed ? "missing renderer relay ack " : "relay "}(${relay.summary})\n`,
      );
      process.exitCode = failed ? 1 : status;
    }
  }
} finally {
  await stopAll();
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
}
