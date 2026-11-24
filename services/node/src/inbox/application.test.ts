import { it } from "@effect/vitest";
import type { InvocationContextShowResult } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { makeApprovalService } from "../approval/index.js";
import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { openPortLeaseDatabase } from "../testing/port-lease-database.js";

import { executeInboxRequest, type InboxRequest } from "./application.js";
import { makeInboxService } from "./service.js";

const LIST: InboxRequest = {
  method: "inbox.list",
  parameters: { limit: 10 },
};

/** The inbox service over a migrated database, with a context the test chooses. */
const run = (
  client: Effect.Effect<InvocationContextShowResult, NodeRuntimeError>,
  credential?: Uint8Array,
) =>
  Effect.gen(function* () {
    const database = openPortLeaseDatabase();
    const semaphore = yield* Semaphore.make(1);
    const approvals = makeApprovalService({ database, semaphore });
    const inbox = makeInboxService({ approvals, database, semaphore });
    return yield* executeInboxRequest({ client, inbox }, LIST, credential);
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

describe("who may read and answer the inbox", () => {
  it.effect("lists for the operator's own client", () =>
    Effect.gen(function* () {
      const operator = showAuthenticatedClientContext("fixture");
      expect(yield* run(operator)).toEqual({ items: [], method: "inbox.list" });
    }),
  );

  it.effect("refuses a caller that carries an Invocation credential", () =>
    Effect.gen(function* () {
      const operator = showAuthenticatedClientContext("fixture");
      const error = yield* Effect.flip(
        run(operator, new Uint8Array(32).fill(7)),
      );
      expect(error.code).toBe("authentication_failed");
    }),
  );

  it.effect(
    "refuses a client that reports an attachment, a Session of either kind and an Execution Node",
    () =>
      Effect.gen(function* () {
        const operator = yield* showAuthenticatedClientContext("fixture");
        const refused = unauthorizedContexts(operator);
        const outcomes = yield* Effect.forEach(refused, ([label, context]) =>
          Effect.flip(run(Effect.succeed(context))).pipe(
            Effect.map((error) => ({ code: error.code, label })),
          ),
        );
        expect(outcomes).toEqual(
          refused.map(([label]) => ({ code: "authentication_failed", label })),
        );
      }),
  );
});
