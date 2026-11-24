import { it } from "@effect/vitest";
import type { InvocationContextShowResult } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  executeProjectInstructionsRequest,
  requireOperator,
} from "./application.js";
import type { ProjectInstructionsRequest } from "./contract.js";
import {
  confirmChange,
  makeProjectInstructionsTestStore,
  OPERATOR,
  previewChange,
  showInstructions,
} from "./testing/store-fixture.js";

/** A Node's Project instructions services over the migrated test database, with the operator `fixture` authenticated. */
const setup = Effect.gen(function* () {
  const { database, operations } = yield* makeProjectInstructionsTestStore;
  const services = {
    client: showAuthenticatedClientContext("fixture"),
    database: operations,
  };
  return {
    operator: yield* services.client,
    rows: () => database.prepare("SELECT * FROM project_instructions").all(),
    run: (request: ProjectInstructionsRequest) =>
      executeProjectInstructionsRequest(services, request),
    services,
  };
});

/** The contexts of a caller that is not the operator's own client, each labelled. */
const unauthorizedContexts = (
  operator: InvocationContextShowResult,
): readonly (readonly [string, InvocationContextShowResult])[] => [
  [
    "a client context that reports an attachment",
    { ...operator, attachmentUsed: true },
  ],
  [
    "a Session carried by an Invocation attachment",
    {
      ...operator,
      attachmentUsed: true,
      principal: { id: "session_01", kind: "session" },
    },
  ],
  [
    "a Session carried by its own credential",
    { ...operator, principal: { id: "session_01", kind: "session" } },
  ],
  [
    "an Execution Node",
    { ...operator, principal: { id: "machine_01", kind: "machine" } },
  ],
];

describe("who may change a Project's instructions", () => {
  it.effect(
    "refuses a caller that carries an Invocation credential, for every operation",
    () =>
      Effect.gen(function* () {
        const { rows, run, services } = yield* setup;
        const previewed = yield* run(previewChange({}));
        const credential = new Uint8Array(32).fill(7);
        const requests: readonly ProjectInstructionsRequest[] = [
          showInstructions(),
          previewChange({}),
          confirmChange(previewed),
        ];
        const errors = yield* Effect.forEach(requests, (request) =>
          Effect.flip(
            executeProjectInstructionsRequest(services, request, credential),
          ),
        );
        errors.forEach((error) => {
          expect(error.code).toBe("authentication_failed");
        });
        expect(rows()).toEqual([]);
      }),
  );

  it.effect("lets the authenticated operator preview, confirm and show", () =>
    Effect.gen(function* () {
      const { run } = yield* setup;
      const previewed = yield* run(previewChange({}));
      expect(previewed).toMatchObject({
        method: "project.instructions.change.preview",
      });
      expect(yield* run(confirmChange(previewed))).toMatchObject({
        delivery: "new",
        method: "project.instructions.change.confirm",
        revision: "1",
      });
      expect(yield* run(showInstructions())).toMatchObject({
        instructions: { revision: "1" },
        method: "project.instructions.show",
      });
    }),
  );
});

describe("which authenticated caller may reach the instructions", () => {
  it.effect("answers the actor of the operator's own client", () =>
    Effect.gen(function* () {
      const operator = yield* showAuthenticatedClientContext("fixture");
      expect(yield* requireOperator(operator)).toBe(OPERATOR);
    }),
  );

  it.effect(
    "refuses a client that reports an attachment, a Session of either kind and an Execution Node",
    () =>
      Effect.gen(function* () {
        const operator = yield* showAuthenticatedClientContext("fixture");
        const refused = unauthorizedContexts(operator);
        const outcomes = yield* Effect.forEach(refused, ([label, context]) =>
          Effect.flip(requireOperator(context)).pipe(
            Effect.map((error) => ({ code: error.code, label })),
          ),
        );
        expect(outcomes).toEqual(
          refused.map(([label]) => ({ code: "authentication_failed", label })),
        );
      }),
  );
});

describe("the client context the handler runs a request under", () => {
  it.effect(
    "refuses a confirmation from every caller that is not the operator's own client, and writes nothing",
    () =>
      Effect.gen(function* () {
        const { operator, rows, run, services } = yield* setup;
        const previewed = yield* run(previewChange({}));
        const refused = unauthorizedContexts(operator);
        const outcomes = yield* Effect.forEach(refused, ([label, context]) =>
          Effect.flip(
            executeProjectInstructionsRequest(
              { ...services, client: Effect.succeed(context) },
              confirmChange(previewed),
            ),
          ).pipe(Effect.map((error) => ({ code: error.code, label }))),
        );
        expect(outcomes).toEqual(
          refused.map(([label]) => ({ code: "authentication_failed", label })),
        );
        expect(rows()).toEqual([]);
      }),
  );

  it.effect(
    "runs the request as the actor the client context names, not as a fixed one",
    () =>
      Effect.gen(function* () {
        const { operator, rows, run, services } = yield* setup;
        const previewed = yield* run(previewChange({}));
        const error = yield* Effect.flip(
          executeProjectInstructionsRequest(
            {
              ...services,
              client: Effect.succeed({ ...operator, actorId: "actor_other" }),
            },
            confirmChange(previewed),
          ),
        );
        expect(error.code).toBe("storage_conflict");
        expect(rows()).toEqual([]);
      }),
  );

  it.effect(
    "reads the client context only after the credential check, and passes on a failed read",
    () =>
      Effect.gen(function* () {
        const { rows, run, services } = yield* setup;
        const previewed = yield* run(previewChange({}));
        const unread = yield* Effect.flip(
          executeProjectInstructionsRequest(
            {
              ...services,
              client: Effect.die("The client context was read."),
            },
            showInstructions(),
            new Uint8Array(32).fill(7),
          ),
        );
        expect(unread.code).toBe("authentication_failed");
        const unreadable = yield* Effect.flip(
          executeProjectInstructionsRequest(
            {
              ...services,
              client: Effect.fail(
                makeNodeRuntimeError(
                  "internal_error",
                  "The authenticated Client invocation context is invalid.",
                ),
              ),
            },
            confirmChange(previewed),
          ),
        );
        expect(unreadable.code).toBe("internal_error");
        expect(rows()).toEqual([]);
      }),
  );
});
