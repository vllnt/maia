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
 * @typedef {{ code: string; node: { stop: () => Promise<void> }; tap: RelayTap }} SeededNode
 * @typedef {{ arguments_: readonly string[]; command: string; custom: boolean; expectedTurns: number; verifyRelay: boolean }} Target
 * @typedef {{ BOOT_MAESTRO_ENV: NodeJS.ProcessEnv; HEARTBEAT_MS: number; SEEDED_MAESTRO_ENV: { readonly MAIA_EXPECT_REPLY: string; readonly MAIA_SEND_TEXT: string; readonly MAIA_SESSION_TITLE: string }; parseSeededMaestroCommand: (argv: readonly string[], script: string) => Target; relayReportLines: (seeded: SeededNode, expectedTurns: number, options: { final: boolean }) => Promise<readonly string[]>; spawnSeededCommand: (target: Target, environment: NodeJS.ProcessEnv, onChild: (child: ChildProcess) => void) => Promise<number>; startSeededMobileNode: (title: string) => Promise<SeededNode>; verifySeededRelay: (stats: unknown, expectedTurns: number) => { ok: boolean; summary: string } }} RelayHarness
 */
const harness = /** @type {RelayHarness} */ (
  await import(
    pathToFileURL(join(ROOT, "apps/web/e2e/relay-tap/relay-tap.ts")).href
  )
);
const target = harness.parseSeededMaestroCommand(
  process.argv.slice(2),
  join(import.meta.dirname, "maestro.sh"),
);
/** @type {{ child?: ChildProcess; seeded?: SeededNode; signaled: boolean; stopped?: Promise<unknown> }} */
const state = { signaled: false };
// Caches the stop once the seeded Node exists, not before, so a signal
// during seeding still stops the Node that seeding returns.
const stopAll = () =>
  state.seeded
    ? (state.stopped ??= Promise.all([
        state.seeded.tap.close(),
        state.seeded.node.stop(),
      ]).catch(Boolean))
    : Promise.resolve();
/** @param {NodeJS.ProcessEnv} environment */
const runChild = (environment) =>
  harness.spawnSeededCommand(target, environment, (child) => {
    state.child = child;
  });
/**
 * The seeded Node, or `false` after a signal or a failed seeding. This
 * drops the failure's error: it can carry the Node's stderr or a Session's
 * failure message, which stay out of the public log.
 * @returns {Promise<SeededNode | false>}
 */
const seed = () =>
  state.signaled
    ? Promise.resolve(false)
    : Promise.resolve()
        .then(() =>
          harness.startSeededMobileNode(
            harness.SEEDED_MAESTRO_ENV.MAIA_SESSION_TITLE,
          ),
        )
        .catch(() => false);
/**
 * Prints the relay's fixed-field lines (`relay-report.ts`); a Node that does
 * not answer, or a failed print, never changes how the run ends.
 * @param {SeededNode} seeded
 * @param {boolean} final
 */
const printReport = (seeded, final) =>
  harness
    .relayReportLines(seeded, target.expectedTurns, { final })
    .then((lines) => {
      lines.forEach((line) => process.stdout.write(`${line}\n`));
    })
    .catch(Boolean);
/**
 * Prints the report every HEARTBEAT_MS while the flows run, so a step the
 * runner kills at its timeout has still said where each turn stood.
 * @param {SeededNode} seeded
 */
const startHeartbeat = (seeded) => {
  const beat = { busy: false };
  return setInterval(() => {
    if (beat.busy || state.signaled) return;
    beat.busy = true;
    void printReport(seeded, false).finally(() => {
      beat.busy = false;
    });
  }, harness.HEARTBEAT_MS).unref();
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
  void (state.seeded ? printReport(state.seeded, true) : Promise.resolve())
    .then(stopAll)
    .finally(() => {
      process.exitCode = signal === "SIGINT" ? 130 : 143;
    });
};
// Held until the stop below ends, not once: a once handler leaves on entry,
// and the temporary-directory handler would then end the process first.
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);
try {
  // Run boot-not-paired before minting the 10-minute pairing code so cold boots never expire it.
  const bootStatus = target.custom
    ? 0
    : await runChild({ ...process.env, ...harness.BOOT_MAESTRO_ENV });
  const seeded = await seed();
  if (!seeded && !state.signaled) {
    process.stderr.write("maestro-node.mjs: seeding failed\n");
    process.exitCode = 1;
  }
  if (seeded) state.seeded = seeded;
  // After a signal, the flows do not run, and the signal's exit code and
  // summary stand; the stop below still stops a Node seeded meanwhile.
  if (seeded && !state.signaled) {
    if (process.env.CI) process.stdout.write(`::add-mask::${seeded.code}\n`);
    const heartbeat = startHeartbeat(seeded);
    const pairedStatus = await runChild({
      ...process.env,
      ...harness.SEEDED_MAESTRO_ENV,
      ["MAIA_NODE_URL"]: seeded.tap.origin,
      ["MAIA_PAIR_CODE"]: seeded.code,
      ...(target.custom ? {} : { ["MAIA_SKIP_BOOT"]: "1" }),
    });
    clearInterval(heartbeat);
    const status = bootStatus === 0 ? pairedStatus : bootStatus;
    const relay = harness.verifySeededRelay(
      seeded.tap.stats,
      target.expectedTurns,
    );
    const failed = status === 0 && target.verifyRelay && !relay.ok;
    if (!state.signaled) {
      (failed ? process.stderr : process.stdout).write(
        `maestro-node.mjs: ${failed ? "missing renderer relay ack " : "relay "}(${relay.summary})\n`,
      );
      process.exitCode = failed ? 1 : status;
      await printReport(seeded, true);
    }
  }
} finally {
  await stopAll();
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
}
