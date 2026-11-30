import { it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { describe, expect } from "vitest";

import {
  authorizedMaiaAgentExecutable,
  requireReadingSession,
} from "./executor-runtime.js";

const shown = (state: string) => () =>
  Effect.succeed({
    authorization: { executablePath: "/opt/maia/bin/maia", state },
  });

describe("the Maia agent's executable", () => {
  it.effect("is the one an active approval vouches, with no prefix", () =>
    Effect.gen(function* () {
      expect(yield* authorizedMaiaAgentExecutable(shown("active"))()).toEqual({
        executable: "/opt/maia/bin/maia",
        prefixArguments: [],
      });
    }),
  );

  it.effect("is refused with no approval, naming the plan to run", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        authorizedMaiaAgentExecutable(() => Effect.undefined)(),
      );
      expect(refused.code).toBe("command_not_implemented");
      expect(refused.message).toContain("maia integration plan maia-agent");
    }),
  );

  it.effect(
    "is refused while the approval is fenced or revoked, never launched",
    () =>
      Effect.gen(function* () {
        const fenced = yield* Effect.flip(
          authorizedMaiaAgentExecutable(shown("cleanup_unknown"))(),
        );
        expect(fenced.message).toContain("fenced");
        const revoked = yield* Effect.flip(
          authorizedMaiaAgentExecutable(shown("revoked"))(),
        );
        expect(revoked.message).toContain("not authorized");
      }),
  );
});

describe("a Maia agent Session's access", () => {
  it.effect(
    "is refused for writing and host Sessions with the reason, before the approval is read",
    () =>
      Effect.gen(function* () {
        const reads = yield* Ref.make(0);
        const require = requireReadingSession(() =>
          Ref.update(reads, (count) => count + 1).pipe(
            Effect.as({
              executable: "/opt/maia/bin/maia",
              prefixArguments: [],
            }),
          ),
        );
        const refused = yield* Effect.forEach(["write", "host"], (access) =>
          Effect.flip(require(access)),
        );
        expect(refused.map(({ code }) => code)).toEqual([
          "command_not_implemented",
          "command_not_implemented",
        ]);
        expect(refused[0]?.message).toContain("runs reading Sessions only");
        expect(yield* Ref.get(reads)).toBe(0);
        yield* require("read");
        expect(yield* Ref.get(reads)).toBe(1);
      }),
  );
});
