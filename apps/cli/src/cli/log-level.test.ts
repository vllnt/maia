import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";
import * as References from "effect/References";

import { makeCli, runCli } from "../index.js";
import type { CliNodeConnector } from "../local-node/index.js";
import { testEnvironment } from "../testing/cli.js";
import { scriptedDependencies } from "../testing/scripted-node.js";

import { configuredLogLevel } from "./log-level.js";

/** Records the log level its command runs at, then finds no Node. */
const observing =
  (levels: string[]): CliNodeConnector =>
  () =>
    Effect.gen(function* () {
      levels.push(yield* References.MinimumLogLevel);
      return yield* Effect.fail(new Error("No Node in this test."));
    });

/** Hands `use` a Maia home whose config.toml holds `config`, or no file. */
const withHome = async <TResult>(
  config: string | undefined,
  use: (home: string) => Promise<TResult>,
): Promise<TResult> => {
  const home = await mkdtemp(join(tmpdir(), "maia-cli-log-level-"));
  try {
    if (config !== undefined)
      await writeFile(join(home, "config.toml"), config);
    return await use(home);
  } finally {
    await rm(home, { force: true, recursive: true });
  }
};

/** Runs the CLI over a Maia home; `source` is how the CLI finds its log level. */
const runWith = (
  source: Parameters<typeof makeCli>[1],
  argv: readonly string[],
  config?: string,
) =>
  withHome(config, async (home) => {
    const levels: string[] = [];
    const stderr: string[] = [];
    const stdout: string[] = [];
    const code = await Effect.runPromise(
      makeCli(scriptedDependencies(observing(levels)), source)(argv, "0.0.0", {
        stderr: (text) => {
          stderr.push(text);
        },
        stdout: (text) => {
          stdout.push(text);
        },
      }).pipe(Effect.provide(testEnvironment([["MAIA_HOME", home]]))),
    );
    return { code, levels, stderr: stderr.join(""), stdout: stdout.join("") };
  });

/** Runs the CLI as the default binding does: it reads the log level of config.toml. */
const run = (argv: readonly string[], config?: string) =>
  runWith(configuredLogLevel, argv, config);

const levelOf = async (config?: string) => {
  const outcome = await run(["status"], config);
  return outcome.levels;
};

void test("a Node-backed command runs at the log.level of config.toml, info when the file sets none", async () => {
  assert.deepEqual(await levelOf('[log]\nlevel = "warn"\n'), ["Warn"]);
  assert.deepEqual(await levelOf('[log]\nlevel = "debug"\n'), ["Debug"]);
  assert.deepEqual(await levelOf(), ["Info"]);
});

void test("an invalid config.toml stops a Node-backed command at start with exit 70", async () => {
  const outcome = await run(["status"], '[log]\nlevel = "loud"\n');
  assert.equal(outcome.code, 70);
  assert.deepEqual(outcome.levels, []);
  assert.match(
    outcome.stderr,
    /config\.toml:2: log\.level: Expected "error" \| "warn" \| "info" \| "debug"/u,
  );
});

void test("a CLI built without a log level source ignores log.level of config.toml", async () => {
  const outcome = await runWith(
    undefined,
    ["status"],
    '[log]\nlevel = "warn"\n',
  );
  assert.deepEqual(outcome.levels, ["Info"]);
});

void test("the default CLI reads config.toml, so an invalid file stops it at start", () =>
  withHome('[log]\nlevel = "loud"\n', async (home) => {
    const output: string[] = [];
    const record = (text: string) => {
      output.push(text);
    };
    const code = await Effect.runPromise(
      runCli(["status"], "0.0.0", { stderr: record, stdout: record }).pipe(
        Effect.provide(testEnvironment([["MAIA_HOME", home]])),
      ),
    );
    assert.equal(code, 70);
    assert.match(output.join(""), /config\.toml:2: log\.level/u);
  }));

void test("help and version do not read config.toml", async () => {
  const broken = "not toml [";
  const version = await run(["version"], broken);
  assert.equal(version.code, 0);
  assert.equal(version.stdout, "0.0.0\n");
  const help = await run(["status", "--help"], broken);
  assert.equal(help.code, 0);
  assert.equal(help.stderr, "");
});
