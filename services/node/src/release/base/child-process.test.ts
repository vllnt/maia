import { it, layer } from "@effect/vitest";
import { Effect } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { expect } from "vitest";

import { platformLayer } from "../../testing/release-fixture.js";

import { runProcess } from "./child-process.js";

const script = (source: string, environment: Record<string, string> = {}) =>
  ChildProcess.make(process.execPath, ["-e", source], {
    env: environment,
    extendEnv: false,
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
  });

layer(platformLayer)("running a program", (it) => {
  it.effect("returns the exit code and both streams", () =>
    Effect.gen(function* () {
      const result = yield* runProcess(
        "script",
        script(
          'process.stdout.write("out"); process.stderr.write("err"); process.exit(3);',
        ),
        "20 seconds",
      );
      expect(result).toEqual({ exitCode: 3, stderr: "err", stdout: "out" });
    }),
  );

  it.effect("gives the program only the environment it was handed", () =>
    Effect.gen(function* () {
      const result = yield* runProcess(
        "script",
        script(
          "process.stdout.write(JSON.stringify(Object.keys(process.env).filter((key) => key.startsWith('MAIA_') || key === 'HOME')));",
          {
            ["MAIA_ONE"]: "1",
          },
        ),
        "20 seconds",
      );
      expect(JSON.parse(result.stdout)).toEqual(["MAIA_ONE"]);
    }),
  );

  it.effect(
    "keeps the first 64 KiB of a chatty program and lets it finish",
    () =>
      Effect.gen(function* () {
        const result = yield* runProcess(
          "script",
          script('process.stdout.write("a".repeat(70000) + "tail");'),
          "20 seconds",
        );
        expect(result.stdout).toHaveLength(64 * 1024);
        expect(result.stdout).not.toContain("tail");
        expect(result.exitCode).toBe(0);
      }),
  );

  it.effect("fails with a release error when the program does not exist", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        runProcess(
          "missing",
          ChildProcess.make("/nonexistent/maia-program", [], {
            extendEnv: false,
          }),
          "20 seconds",
        ),
      );
      expect(error).toMatchObject({ code: "release_failed" });
      expect(error.message).toContain("missing");
    }),
  );
});

it.live("stops a program that outlives its deadline and says so", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      runProcess(
        "slow script",
        script("setTimeout(() => undefined, 60000);"),
        "300 millis",
      ),
    );
    expect(error).toMatchObject({ code: "release_failed" });
    expect(error.message).toContain("slow script");
    expect(error.message).toContain("deadline");
  }).pipe(Effect.provide(platformLayer)),
);
