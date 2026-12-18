import { it } from "@effect/vitest";
import { EXECUTOR_IDS, sessionSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import { setSessionSettingsRequest } from "./settings.js";

it.effect(
  "refuses an unverifiable default before storing a settings edit",
  () => {
    const session = sessionSchema.parse({
      createdAt: "2026-11-24T08:00:00.000Z",
      executor: {
        connectionId: "account_bound",
        effort: "high",
        kind: EXECUTOR_IDS.codex,
        model: "active-model",
      },
      id: "session_1",
      projectId: "project_1",
      revision: "3",
      schemaVersion: 4,
      state: "idle",
      updatedAt: "2026-11-24T08:00:00.000Z",
      workspaceId: "workspace_1",
      workspaceRevision: "1",
    });
    const effort: null = JSON.parse("null");
    return setSessionSettingsRequest(
      {
        database: {
          findCommand: () => Effect.undefined,
          readSessionRuntimeSettings: () => Effect.succeed(session),
          setSessionSettings: () => Effect.die("Unexpected settings write"),
          switchSessionModel: () => Effect.die("Unexpected model switch"),
        },
        verifyModelDefault: (connectionId, model) =>
          Effect.sync(() => {
            expect(connectionId).toBe("account_bound");
            expect(model).toBe("unlisted-model");
          }).pipe(
            Effect.andThen(
              Effect.fail(
                makeNodeRuntimeError("configuration_invalid", "No default"),
              ),
            ),
          ),
      },
      {
        commandId: "command_1",
        effort,
        expectedRevision: "3",
        model: "unlisted-model",
        sessionId: session.id,
      },
      { actorId: "actor_local_user", requestDigest: "test_digest" },
    ).pipe(
      Effect.flip,
      Effect.map((error) => {
        expect(error.code).toBe("configuration_invalid");
      }),
    );
  },
);
