import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  markRestorePoint,
  planRestore,
  restoreBackup,
  type RunScript,
  type ScriptResult,
} from "./index.js";

const BACKUP = `migration-v40-${"b".repeat(32)}.sqlite`;
const STEP = {
  home: "/home/maia",
  nonce: "c".repeat(32),
  runtime: "/usr/bin/node",
  stateDirectory: "/state/default",
};

/** A runner that answers every script with `result` and records the names it ran. */
const answering = (result: Partial<ScriptResult>, ran: string[] = []) => {
  const run: RunScript = (name) => {
    ran.push(name);
    return Effect.succeed({ exitCode: 0, stderr: "", stdout: "", ...result });
  };
  return run;
};

describe("the restore of a local switch back", () => {
  it.effect("plans the backup the check names, with its schema version", () =>
    Effect.gen(function* () {
      const ran: string[] = [];
      const planned = yield* planRestore(
        answering(
          {
            stdout: `restore=unsafe\nreason=migrated\nmarked=40\nlive=41\nbackup=${BACKUP}\n`,
          },
          ran,
        ),
        { ...STEP, release: "0.1.0-canary.1" },
      );

      expect(planned).toEqual({ backup: BACKUP, schemaVersion: 40 });
      expect(ran).toEqual(["restore check"]);
    }),
  );

  const refusals = [
    ["restore=unsafe\nreason=no_marker\n", "no complete restore point"],
    [
      "restore=unsafe\nreason=migrated\nmarked=40\nlive=41\n",
      "migration backup of the data from before the switch is missing",
    ],
    [
      "restore=unsafe\nreason=other_release\n",
      "restore point records a switch from another version",
    ],
    ["restore=none\n", "not above the schema version"],
    ["restore=unsafe\nreason=strange\n", "an answer Maia does not know"],
  ] as const;
  refusals.forEach(([stdout, why]) => {
    it.effect(`refuses and names why for ${JSON.stringify(stdout)}`, () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          planRestore(answering({ stdout }), {
            ...STEP,
            release: "0.1.0-canary.1",
          }),
        );

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain("newer than 0.1.0-canary.1 can read");
        expect(error.message).toContain(why);
        expect(error.message).toContain("Nothing was changed");
      }),
    );
  });

  it.effect(
    "refuses a restore whose script restored another backup or none",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          restoreBackup(
            answering({
              stdout: `backup=migration-v40-${"d".repeat(32)}.sqlite\nrestore=restored\n`,
            }),
            {
              ...STEP,
              planned: { backup: BACKUP, schemaVersion: 40 },
              release: "0.1.0-canary.1",
            },
          ),
        );

        expect(error).toMatchObject({ code: "release_refused" });
      }),
  );

  it.effect("fails a restore point whose script exits with an error", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        markRestorePoint(answering({ exitCode: 2 }), {
          ...STEP,
          from: "0.1.0-canary.1",
          to: "0.1.0-canary.2",
        }),
      );

      expect(error.message).toContain(
        "Taking the restore point of profile data before the switch to 0.1.0-canary.2 failed",
      );
    }),
  );
});
