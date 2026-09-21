import { it } from "@effect/vitest";
import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import type { InteractionRequest } from "../interaction/contract.js";
import {
  answerRequest,
  cancelRequest,
  createRequest,
  interactionFixture,
  listRequest,
  showRequest,
} from "../interaction/fixture.test-support.js";
import { RepositoryInspector } from "../project-workspace/repository/inspector.js";

import { executeLocalControlRequest } from "./control-request.js";

const inaccessible = (): never => {
  throw new Error(
    "An unavailable interaction touched runtime or storage authority.",
  );
};
const services: Parameters<typeof executeLocalControlRequest>[0] = {
  get codex(): never {
    return inaccessible();
  },
  get database(): never {
    return inaccessible();
  },
  get execution(): never {
    return inaccessible();
  },
  get installedHarnesses(): never {
    return inaccessible();
  },
  get maiaVersion(): never {
    return inaccessible();
  },
  get monitor(): never {
    return inaccessible();
  },
  profile: "fixture",
  get runtimeDirectory(): never {
    return inaccessible();
  },
  get terminal(): never {
    return inaccessible();
  },
};
const inspector = RepositoryInspector.of({
  inspect: inaccessible,
  revalidate: inaccessible,
});
const mutation = {
  commandId: "command_01",
  expectedRevision: "1",
  interactionId: "interaction_01",
};
const requests = [
  {
    method: "interaction.create",
    parameters: {
      body: "Record a preference",
      commandId: "command_01",
      expectedSessionRevision: "1",
      kind: "question",
      origin: { kind: "external-cli" },
      projectId: "project_01",
      sessionId: "session_01",
      subject: "Progress",
    },
  },
  { method: "interaction.cancel", parameters: mutation },
  {
    method: "interaction.respond",
    parameters: { ...mutation, answer: { kind: "text", value: "Yes" } },
  },
  {
    method: "interaction.list",
    parameters: { limit: 8, projectId: "project_01", sessionId: "session_01" },
  },
  {
    method: "interaction.show",
    parameters: { interactionId: "interaction_01" },
  },
] as const satisfies readonly LocalNodeRequestPayload[];

it.effect(
  "routes all five interaction operations into the existing Effect database authority without touching runtime services",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      const wired: typeof services = Object.create(services, {
        database: { value: fixture.operations },
      });
      const route = (request: InteractionRequest) =>
        executeLocalControlRequest(wired, request, "request_01").pipe(
          Effect.provideService(RepositoryInspector, inspector),
        );
      expect(yield* route(createRequest("command_create"))).toMatchObject({
        actorId: "actor_local_user",
        method: "interaction.create",
      });
      expect(yield* route(listRequest())).toMatchObject({
        items: [{ interactionId: "interaction_1" }],
        method: "interaction.list",
      });
      expect(yield* route(showRequest())).toMatchObject({
        interaction: { lifecycleStatus: "pending" },
        method: "interaction.show",
      });
      expect(yield* route(answerRequest())).toMatchObject({
        interaction: { lifecycleStatus: "answered" },
        method: "interaction.respond",
      });
      yield* route(createRequest("command_second"));
      const cancel = cancelRequest();
      expect(
        yield* route({
          ...cancel,
          parameters: { ...cancel.parameters, interactionId: "interaction_2" },
        }),
      ).toMatchObject({
        interaction: { lifecycleStatus: "cancelled" },
        method: "interaction.cancel",
      });
    }).pipe(Effect.scoped),
);
it.effect(
  "an external-cli origin never substitutes for operator identity on any interaction operation",
  () =>
    Effect.forEach(
      [new Uint8Array(), new Uint8Array([1, 2, 3])],
      (invocationCredential) =>
        Effect.forEach(requests, (request) =>
          Effect.gen(function* () {
            const error = yield* Effect.flip(
              executeLocalControlRequest(services, request, {
                commandId: "request_01",
                invocationCredential,
              }).pipe(Effect.provideService(RepositoryInspector, inspector)),
            );
            expect(error.code).toBe("authentication_failed");
          }),
        ),
    ),
);
