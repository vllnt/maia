import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";

import type { CliServices } from "../command-line/index.js";
import {
  type CliDependencies,
  type CliDependencyResolver,
  type CliIo,
  makeCli,
  runCli,
} from "../index.js";

/** One CLI invocation as a test awaits it: the exit code. */
export type TestCli = (
  arguments_: readonly string[],
  version: string,
  io: CliIo,
) => Promise<number>;

/** The CLI over a dependency binding, each invocation run to its exit code. */
export const makeTestCli = (
  dependencies: CliDependencies | CliDependencyResolver,
): TestCli => {
  const cli = makeCli(dependencies);
  return (arguments_, version, io) =>
    Effect.runPromise(cli(arguments_, version, io));
};

/** The default CLI, each invocation run to its exit code. */
export const runTestCli: TestCli = (arguments_, version, io) =>
  Effect.runPromise(runCli(arguments_, version, io));

/** A dependency the command under test must not call; a call is a defect. */
export const unexpected = (): Effect.Effect<never> =>
  Effect.die(new Error("The dependency should not be called."));

/** Runs a program that needs the CLI's services, as a test awaits it. */
export const runWithCliServices = <TValue, TError>(
  program: Effect.Effect<TValue, TError, CliServices>,
): Promise<TValue> =>
  Effect.runPromise(program.pipe(Effect.provide(NodeCrypto.layer)));

/**
 * An environment for Config reads: these variables and nothing ambient but
 * the run's throwaway `MAIA_HOME` (`scripts/lib/test-environment.mjs`), so
 * `config.toml` is never read from a real home. A variable list that names
 * `MAIA_HOME` wins.
 */
export const testEnvironment = (
  variables: readonly (readonly [string, string])[],
) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnvRecord({
      ...(process.env.MAIA_HOME === undefined
        ? {}
        : { ["MAIA_HOME"]: process.env.MAIA_HOME }),
      ...Object.fromEntries(variables),
    }),
  );

/**
 * A new Maia home whose `config.toml` sets `runtime.root`, inside the run's
 * throwaway `MAIA_HOME` when there is one. A CLI started with `MAIA_HOME` set
 * to it looks for its Node under `runtimeRoot` alone.
 */
export const runtimeRootHome = (runtimeRoot: string): string => {
  const home = mkdtempSync(
    join(process.env.MAIA_HOME ?? tmpdir(), "runtime-root-home-"),
  );
  writeFileSync(
    join(home, "config.toml"),
    `[runtime]\nroot = ${JSON.stringify(runtimeRoot)}\n`,
  );
  return home;
};
