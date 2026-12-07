import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { sessionPrincipalFixture } from "../testing/session-principal.js";

it.effect(
  "names the corrective action when the send targets another Node's Session",
  () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const refusal = yield* Effect.flip(
        node.operator({
          method: "turn.send",
          parameters: {
            commandId: "command_missing_session",
            expectedRevision: "1",
            input: { text: "Continue.", type: "text" },
            sessionId: `session_${"f".repeat(32)}`,
          },
        }),
      );
      expect(refusal).toMatchObject({
        code: "resource_not_found",
        message:
          "The Session was not found on this Node. Select the Node that holds it, then try again.",
      });
      expect(node.executors.launched).toEqual([]);
      expect(
        node.raw.prepare("SELECT count(*) AS count FROM session_turns").get(),
      ).toMatchObject({ count: 0 });
    }).pipe(Effect.scoped),
);
