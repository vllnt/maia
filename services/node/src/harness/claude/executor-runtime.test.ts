import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  authorizedClaudeExecutable,
  authorizedClaudeLoginExecutable,
} from "./executor-runtime.js";

const approval =
  (ownerKinds: readonly string[], state = "active") =>
  () =>
    Effect.succeed({
      authorization: {
        executablePath: "/opt/claude/bin/claude",
        executableSha256: "a".repeat(64),
        ownerKinds,
        state,
      },
    });

describe("the approved claude for a new account's sign-in", () => {
  it.effect("runs under an approval that names the sign-in owner", () =>
    Effect.gen(function* () {
      const resolve = authorizedClaudeLoginExecutable(
        approval(["claude-code-login", "claude-code-session"]),
      );
      expect(yield* resolve()).toEqual({
        executable: "/opt/claude/bin/claude",
        executableSha256: "a".repeat(64),
      });
    }),
  );

  it.effect(
    "is refused under an earlier approval, which keeps its Sessions, and names the command that widens it",
    () =>
      Effect.gen(function* () {
        const earlier = approval(["claude-code-session"]);
        const refused = yield* Effect.flip(
          authorizedClaudeLoginExecutable(earlier)(),
        );
        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain(
          "maia integration apply claude-code --plan <plan-id>",
        );
        expect(yield* authorizedClaudeExecutable(earlier)()).toMatchObject({
          executable: "/opt/claude/bin/claude",
        });
      }),
  );

  it.effect("is refused without an active approval", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        authorizedClaudeLoginExecutable(
          approval(["claude-code-login", "claude-code-session"], "revoked"),
        )(),
      );
      expect(refused.code).toBe("command_not_implemented");
    }),
  );
});
