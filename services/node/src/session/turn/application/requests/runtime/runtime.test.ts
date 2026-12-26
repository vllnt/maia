import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { makeNode, type Node } from "../testing/steer-node.js";
import { heldTurn } from "../testing/steer-records.js";

import { checkTurnLine, selectTurnRuntime } from "./runtime.js";

const sessionOf = ({ services }: Node) =>
  services.database
    .showSession(heldTurn.sessionId)
    .pipe(Effect.map(({ session }) => session));

describe("checkTurnLine", () => {
  it.effect(
    "returns text that is no command line without reading the Session",
    () =>
      Effect.gen(function* () {
        const { services } = yield* makeNode();
        const text = yield* checkTurnLine(
          services,
          "Use the other API.",
          Effect.die("The Session was read."),
        );

        expect(text).toBe("Use the other API.");
      }),
  );

  it.effect(
    "returns a slash word the Session's executor does not declare",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode();
        const text = yield* checkTurnLine(
          node.services,
          "/unknown keep the plan",
          sessionOf(node),
        );

        expect(text).toBe("/unknown keep the plan");
      }),
  );

  it.effect("refuses a command line the Session's executor declares", () =>
    Effect.gen(function* () {
      const node = yield* makeNode();
      const refusal = yield* Effect.flip(
        checkTurnLine(node.services, "/compact keep the plan", sessionOf(node)),
      );

      expect(refusal.message).toBe(
        "/compact is a command of the test-steer executor: run it as a Session command, not as a message.",
      );
    }),
  );
});

describe("selectTurnRuntime", () => {
  it.effect("refuses a managed Pi Session on a Node that runs no Pi", () =>
    Effect.gen(function* () {
      const { services } = yield* makeNode();
      const refusal = yield* Effect.flip(
        selectTurnRuntime(
          {
            ...services,
            database: {
              ...services.database,
              readSessionIdentity: () =>
                Effect.succeed({ profile: "pi-rpc", runtime: "pi" } as const),
            },
          },
          heldTurn.sessionId,
        ),
      );

      expect(refusal.code).toBe("command_not_implemented");
      expect(refusal.message).toBe(
        "Managed Pi turns are not enabled by this node.",
      );
    }),
  );
});
