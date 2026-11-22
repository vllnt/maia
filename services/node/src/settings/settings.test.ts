import { Effect, References } from "effect";
import { describe, expect, it } from "vitest";

import { withProcessSettings } from "./settings.js";
import { scriptedProcess } from "./testing/scripted-process.js";

const HOME = "/srv/maia";
const FILE = `${HOME}/config.toml`;

/** Runs a command that reports the log level it sees, under a scripted config.toml. */
const start = async (arguments_: readonly string[], config?: string) => {
  const reported: string[] = [];
  const levels: string[] = [];
  const code = await Effect.runPromise(
    withProcessSettings(
      arguments_,
      (message) => {
        reported.push(message);
      },
      "0.1.0-canary.64",
    )(
      Effect.gen(function* () {
        levels.push(yield* References.MinimumLogLevel);
        return 0;
      }),
    ).pipe(
      Effect.provide(
        scriptedProcess({
          environment: { ["MAIA_HOME"]: HOME },
          files: config === undefined ? {} : { [FILE]: config },
        }),
      ),
    ),
  );
  return { code, levels, reported };
};

const levelFor = async (config?: string) => {
  const outcome = await start(["serve"], config);
  return outcome.levels;
};

describe("settings at start", () => {
  it("gives the command the log level of config.toml, info when the file sets none", async () => {
    expect(await levelFor('[log]\nlevel = "warn"\n')).toEqual(["Warn"]);
    expect(await levelFor('[log]\nlevel = "debug"\n')).toEqual(["Debug"]);
    expect(await levelFor()).toEqual(["Info"]);
  });

  it("refuses an invalid log level before the command runs, naming the key and the line", async () => {
    const outcome = await start(["serve"], '[log]\nlevel = "loud"\n');
    expect(outcome.code).toBe(70);
    expect(outcome.levels).toEqual([]);
    expect(outcome.reported).toEqual([
      `${FILE}:2: log.level: Expected "error" | "warn" | "info" | "debug"\n`,
    ]);
  });

  it("refuses an invalid network setting the same way", async () => {
    const outcome = await start(
      ["release"],
      '[network]\nhttps_proxy = "proxy"\n',
    );
    expect(outcome.code).toBe(70);
    expect(outcome.reported[0]).toContain("network.https_proxy");
  });

  it("lets help and version run when config.toml is broken", async () => {
    const commands = ["--help", "-h", "help", "--version", "-v", "version"];
    const outcomes = await Promise.all(
      commands.map((command) => start([command], "not toml [")),
    );
    expect(outcomes.map(({ code }) => code)).toEqual(commands.map(() => 0));
    expect(outcomes.flatMap(({ reported }) => reported)).toEqual([]);
  });
});
