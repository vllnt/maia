import { it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { describe, expect } from "vitest";

import { resolvePiRpcExecutable } from "../../integration-authorization/index.js";

import {
  authorizedMaiaAgentExecutable,
  authorizedPiExecutable,
  piExecutorUnavailable,
  requireReadingSession,
} from "./executor-runtime.js";

const shown = (state: string) => () =>
  Effect.succeed({
    authorization: { executablePath: "/opt/maia/bin/agent", state },
  });

const EXECUTORS = [
  ["maia-agent", authorizedMaiaAgentExecutable],
  [
    "pi",
    (show: Parameters<typeof authorizedMaiaAgentExecutable>[0]) =>
      authorizedPiExecutable("pi", show),
  ],
] as const;

describe.each(EXECUTORS)("the %s executable", (executorId, authorized) => {
  it.effect("is the one an active approval vouches, with no prefix", () =>
    Effect.gen(function* () {
      expect(yield* authorized(shown("active"))()).toEqual({
        executable: "/opt/maia/bin/agent",
        prefixArguments: [],
      });
    }),
  );

  it.effect("is refused with no approval, naming the plan to run", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(authorized(() => Effect.undefined)());
      expect(refused.code).toBe("command_not_implemented");
      expect(refused.message).toContain(`maia integration plan ${executorId}`);
    }),
  );

  it.effect(
    "is refused while the approval is fenced or revoked, never launched",
    () =>
      Effect.gen(function* () {
        const fenced = yield* Effect.flip(
          authorized(shown("cleanup_unknown"))(),
        );
        expect(fenced.message).toContain("fenced");
        const revoked = yield* Effect.flip(authorized(shown("revoked"))());
        expect(revoked.message).toContain("not authorized");
      }),
  );
});

describe("pi's availability", () => {
  const missingPath = "/nonexistent/maia-test-path";

  it.effect(
    "is a missing binary's reason when no pi is on the Node's PATH, before the approval is read",
    () =>
      Effect.gen(function* () {
        const reads = yield* Ref.make(0);
        const reason = yield* piExecutorUnavailable(
          () => resolvePiRpcExecutable("pi", missingPath),
          () =>
            Ref.update(reads, (count) => count + 1).pipe(
              Effect.andThen(authorizedPiExecutable("pi", shown("active"))),
            ),
        )();
        expect(reason).toBe(
          "No executable pi was found on the Node's PATH for the pi integration.",
        );
        expect(yield* Ref.get(reads)).toBe(0);
      }),
  );

  it.effect(
    "is the approval's reason when pi is on the PATH but no person approved it",
    () =>
      Effect.gen(function* () {
        const reason = yield* piExecutorUnavailable(
          () => Effect.succeed("/opt/bin/pi"),
          authorizedPiExecutable("pi", () => Effect.undefined),
        )();
        expect(reason).toContain("maia integration plan pi");
      }),
  );

  it.effect("is nothing once pi is on the PATH and approved", () =>
    Effect.gen(function* () {
      const reason = yield* piExecutorUnavailable(
        () => Effect.succeed("/opt/bin/pi"),
        authorizedPiExecutable("pi", shown("active")),
      )();
      expect(reason).toBeUndefined();
    }),
  );
});

describe.each(["maia-agent", "pi"] as const)(
  "a %s Session's access",
  (executorId) => {
    it.effect(
      "is refused for writing and host Sessions with the reason, before the approval is read",
      () =>
        Effect.gen(function* () {
          const reads = yield* Ref.make(0);
          const require = requireReadingSession(executorId, () =>
            Ref.update(reads, (count) => count + 1).pipe(
              Effect.as({
                executable: "/opt/maia/bin/agent",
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
          expect(refused[0]?.message).toContain(
            `The ${executorId} executor runs reading Sessions only`,
          );
          expect(yield* Ref.get(reads)).toBe(0);
          yield* require("read");
          expect(yield* Ref.get(reads)).toBe(1);
        }),
    );
  },
);
