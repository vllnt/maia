import {
  MAIA_PROTOCOL_VERSION,
  WEBHOOK_SECRET_ENV_PREFIX,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { admitRequest } from "./parse.js";

const envelope = (method: string, parameters: object) => ({
  kind: "request",
  messageId: "request_parse",
  payload: { method, parameters },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

/** The admission of a preview that adds a webhook signing with `variable`. */
const addSigningWith = (variable: string) =>
  admitRequest(
    envelope("webhooks.change.preview", {
      change: {
        kind: "add",
        spec: {
          allowPrivate: false,
          events: ["session.idle"],
          filters: [],
          secretEnv: variable,
          url: "https://receiver.example/hook",
        },
      },
      commandId: "command_hook",
    }),
    [MAIA_PROTOCOL_VERSION],
  );

describe("Node API request admission", () => {
  it("explains why a routine template cannot provide a route for its target Session", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const refused = yield* admitRequest(
          envelope("routine.create.preview", {
            commandId: "command_routine",
            name: "Check",
            schedule: { expression: "*/15 * * * *", timezone: "UTC" },
            template: {
              executor: "pi",
              mode: "continue",
              projectId: "project_01",
              prompt: "private prompt fixture",
              sessionId: "session_target",
            },
          }),
          [MAIA_PROTOCOL_VERSION],
        ).pipe(Effect.flip);
        expect(refused.code).toBe("frame_invalid");
        expect(refused.message).toContain(
          "a target Session only in the continue mode with no route of its own",
        );
        expect(refused.message).not.toContain("private prompt fixture");
      }),
    ));

  it("refuses the removed session.spawn as a frame no operation matches (D-338)", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const refused = yield* admitRequest(
          envelope("session.spawn", {
            commandId: "command_spawn",
            expectedRevision: "0",
            harness: "pi",
            parentSessionId: "session_parent",
            workspaceId: "workspace_01",
          }),
          [MAIA_PROTOCOL_VERSION],
        ).pipe(Effect.flip);
        expect(refused.code).toBe("frame_invalid");
        const admitted = yield* admitRequest(envelope("node.status", {}), [
          MAIA_PROTOCOL_VERSION,
        ]);
        expect(admitted.request.payload.method).toBe("node.status");
      }),
    ));

  it("refuses a webhook that signs with another variable as an invalid frame, whatever the variable holds (WEBHOOK-SECRETENV)", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const held = yield* addSigningWith("PATH").pipe(Effect.flip);
        const unset = yield* addSigningWith("MAIA_NEVER_SET_BY_ANYONE").pipe(
          Effect.flip,
        );
        expect(held.code).toBe("frame_invalid");
        expect(held.message).toBe(
          "The Node API request does not match the protocol schema.",
        );
        expect([unset.code, unset.message]).toEqual([held.code, held.message]);
        const admitted = yield* addSigningWith(
          `${WEBHOOK_SECRET_ENV_PREFIX}HOOK`,
        );
        expect(admitted.request.payload.method).toBe("webhooks.change.preview");
      }),
    ));
});
