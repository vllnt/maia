import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  answerRequest,
  cancelRequest,
  createRequest,
  databaseSnapshot,
  interactionFixture,
  listRequest,
  showRequest,
} from "../../testing/storage/index.js";

import { executeInteractionRequest } from "./application.js";

it.effect(
  "derives the operator actor from the existing authenticated client context",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      const services = { database: fixture.operations, profile: "fixture" };
      const created = yield* executeInteractionRequest(
        services,
        createRequest("command_create"),
      );
      expect(created).toMatchObject({
        actorId: "actor_local_user",
        interaction: { requestingActorId: "actor_local_user" },
      });
      const before = yield* databaseSnapshot(fixture.database);
      const request = createRequest("command_forged");
      const forged = {
        ...request,
        parameters: { ...request.parameters, actorId: "actor_other" },
      };
      expect(
        (yield* Effect.flip(executeInteractionRequest(services, forged))).code,
      ).toBe("frame_invalid");
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
      expect(
        yield* executeInteractionRequest(services, answerRequest()),
      ).toMatchObject({
        interaction: {
          lifecycleStatus: "answered",
          wakeDisposition: "record-only",
        },
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "denies any Invocation attachment before accessing database or identity services for every method",
  () =>
    Effect.gen(function* () {
      const services = {
        get database(): never {
          throw new Error("Denied interaction accessed the database.");
        },
        get profile(): never {
          throw new Error("Denied interaction requested operator identity.");
        },
      };
      yield* Effect.forEach(
        [new Uint8Array(), new Uint8Array([1, 2, 3])],
        (credential) =>
          Effect.forEach(
            [
              createRequest("command_create"),
              listRequest(),
              showRequest(),
              answerRequest(),
              cancelRequest(),
            ],
            (request) =>
              Effect.gen(function* () {
                const error = yield* Effect.flip(
                  executeInteractionRequest(services, request, credential),
                );
                expect(error.code).toBe("authentication_failed");
              }),
          ),
      );
    }),
);
