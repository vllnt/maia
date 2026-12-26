import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../../index.js";

const routineId = `routine_${"a".repeat(32)}`;

["update", "move", "disable", "run"].forEach((verb) => {
  void test(`routine ${verb} on a Node without its operations names the change it cannot run`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const stderr: string[] = [];
        const io: CliIo = {
          stderr: (text) => stderr.push(text),
          stdout: () => 0,
        };
        const cli = makeCli({} as CliDependencies);
        assert.equal(
          yield* cli(
            [
              "routine",
              verb,
              routineId,
              "--expected-revision",
              "1",
              "--dry-run",
            ],
            "0.0.0",
            io,
          ),
          64,
        );
        assert.ok(stderr.join("").includes(`Routine ${verb} is unavailable.`));
      }),
    ));
});
