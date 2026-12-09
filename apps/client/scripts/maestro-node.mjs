/** Starts a loopback seeded Maia Node, runs Maestro (or `-- <cmd>`), and tears down. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const ROOT = join(import.meta.dirname, "../../..");
const NODE_BIN = join(ROOT, "services/node/dist/bin/maia-node.mjs");
const TITLE = "Mobile stream check";
/**
 * @typedef {import("node:child_process").ChildProcess} ChildProcess
 * @typedef {{ close: () => Promise<void>; origin: string; stats: unknown }} RelayTap
 * @typedef {{ startSeededMobileNode: (title: string) => Promise<{ code: string; node: { stop: () => Promise<void> }; tap: RelayTap }>; verifySeededRelay: (stats: unknown, expectedTurns: number) => { ok: boolean; summary: string } }} RelayHarness
 */
/** @param {readonly string[]} argv */
const parseCommand = (argv) => {
  const cut = argv.indexOf("--");
  if (cut !== -1 && argv[cut + 1])
    return {
      arguments_: argv.slice(cut + 2),
      command: argv[cut + 1] ?? "",
      expectedTurns: Number(process.env.MAIA_REQUIRE_RELAY_TURNS ?? 0),
      verifyRelay: process.env.MAIA_REQUIRE_RELAY === "1",
    };
  const [device, repeats = "3", ...extra] = argv;
  if (
    cut !== -1 ||
    (device !== "iphone" && device !== "ipad") ||
    extra.length > 0
  )
    throw new Error("usage: maestro-node.mjs iphone|ipad [repeats]");
  return {
    arguments_: [join(import.meta.dirname, "maestro.sh"), device, repeats],
    command: "sh",
    expectedTurns: Number(repeats),
    verifyRelay: true,
  };
};
const target = parseCommand(process.argv.slice(2));
if (!existsSync(NODE_BIN)) throw new Error("Build @maiaos/node first.");
const harness = /** @type {RelayHarness} */ (
  await import(pathToFileURL(join(ROOT, "apps/web/e2e/relay-tap.ts")).href)
);
const { code, node, tap } = await harness.startSeededMobileNode(TITLE);
/** @type {Promise<unknown> | undefined} */
let stopped;
/** @type {ChildProcess | undefined} */
let child;
const stopAll = () =>
  (stopped ??= Promise.all([tap.close(), node.stop()]).catch(Boolean));
/** @param {"SIGINT" | "SIGTERM"} signal */
const onSignal = (signal) => {
  child?.kill(signal);
  void stopAll().finally(() => {
    process.exitCode = signal === "SIGINT" ? 130 : 143;
  });
};
process.once("SIGINT", onSignal);
process.once("SIGTERM", onSignal);
try {
  if (process.env.CI) process.stdout.write(`::add-mask::${code}\n`);
  const status = await new Promise((resolve, reject) => {
    const environment = {
      ...process.env,
      ["MAIA_EXPECT_REPLY"]: "Heard: Live turn check",
      ["MAIA_NODE_URL"]: tap.origin,
      ["MAIA_PAIR_CODE"]: code,
      ["MAIA_SEND_TEXT"]: "Live turn check",
      ["MAIA_SESSION_TITLE"]: TITLE,
    };
    child = spawn(target.command, target.arguments_, {
      env: environment,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (exitStatus) => {
      resolve(exitStatus ?? 1);
    });
  });
  const relay = harness.verifySeededRelay(tap.stats, target.expectedTurns);
  const failed = status === 0 && target.verifyRelay && !relay.ok;
  (failed ? process.stderr : process.stdout).write(
    `maestro-node.mjs: ${failed ? "missing renderer relay ack " : "relay "}(${relay.summary})\n`,
  );
  process.exitCode = failed ? 1 : status;
} finally {
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
  await stopAll();
}
