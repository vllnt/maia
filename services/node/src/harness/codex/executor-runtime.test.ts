import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { authorizedCodexExecutable } from "./executor-runtime.js";

describe("Codex executor authorization gate", () => {
  it("launches only the actively authorized executable", async () => {
    const resolve = authorizedCodexExecutable(() =>
      Effect.succeed({
        authorization: {
          executablePath: "/opt/codex/bin/codex",
          state: "active",
        },
      }),
    );
    expect(await Effect.runPromise(resolve())).toEqual({
      executable: "/opt/codex/bin/codex",
      prefixArguments: [],
    });
  });

  it("fails closed without active authorization", async () => {
    const states = [
      undefined,
      { authorization: { executablePath: "/x", state: "revoked" } },
    ];
    const outcomes = await Promise.all(
      states.map((shown) =>
        Effect.runPromise(
          Effect.flip(authorizedCodexExecutable(() => Effect.succeed(shown))()),
        ),
      ),
    );
    expect(outcomes.map((error) => error.code)).toEqual([
      "command_not_implemented",
      "command_not_implemented",
    ]);
  });
});
