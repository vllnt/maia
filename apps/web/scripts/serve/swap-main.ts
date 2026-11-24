#!/usr/bin/env node
import process from "node:process";

import { Effect, Layer } from "effect";

import { COLOR_PORTS } from "./colors.ts";
import { stateRoot } from "./config.ts";
import { httpHealth } from "./health.ts";
import { runProcess } from "./process.ts";
import { EXIT, runCommand } from "./swap-command.ts";
import { systemdUnits } from "./units.ts";

/** The watchdog stops a swap that has not ended by now: the contract promises it ends within 120 s. */
const WATCHDOG_MS = 118_000;

const report = (line: string) => {
  process.stderr.write(`maia-web-swap: ${line}\n`);
};

/**
 * `maia-web-swap` as a process: the update step that switches the web app to
 * an unpacked release. It touches the two colours' user units, the front
 * proxy's state file and its own lock, and nothing of the Node.
 */
const program = Effect.gen(function* () {
  const root = stateRoot(process.env);
  if (root === undefined) {
    report("MAIA_WEB_STATE must be an absolute folder.");
    return EXIT.usage;
  }
  const result = yield* runCommand(process.argv.slice(2), {
    colorPorts: COLOR_PORTS,
    drainMs: 5000,
    healthMs: 40_000,
    overallMs: 100_000,
    report,
    root,
  });
  process.stdout.write(result.stdout);
  return result.code;
}).pipe(Effect.provide(Layer.mergeAll(systemdUnits, httpHealth)));

setTimeout(() => {
  report("The swap ran out of time.");
  process.exit(EXIT.failed);
}, WATCHDOG_MS).unref();

runProcess(program, EXIT.failed);
