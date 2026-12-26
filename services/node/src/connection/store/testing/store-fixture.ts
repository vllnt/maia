import { Effect, Semaphore } from "effect";

import { makeMigratedTestDatabase } from "../../../testing/database/index.js";
import { makeConnectionDatabaseOperations } from "../../index.js";
import type { ConnectionRequest } from "../../records/index.js";

export const accountsDirectory = "/private/maia/state/accounts";
export const connectionFixtureWith = (defaultAccountSessions?: number) =>
  Effect.gen(function* () {
    const database = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const value = makeMigratedTestDatabase("1970-01-01T00:00:00.000Z");
        return value;
      }),
      (value) =>
        Effect.sync(() => {
          value.close();
        }),
    );
    let id = 0;
    const operations = makeConnectionDatabaseOperations({
      accountsDirectory,
      ...(defaultAccountSessions === undefined
        ? {}
        : { defaultAccountSessions }),
      database,
      makeId: () => `connection_${String(++id)}`,
      semaphore: yield* Semaphore.make(1),
    });
    const run = (request: ConnectionRequest) =>
      operations.executeConnectionRequest("actor_local_user", request);
    return { database, operations, run };
  });
export const connectionFixture = connectionFixtureWith();
export const create = (
  commandId: string,
  overrides: Partial<
    Extract<ConnectionRequest, { method: "connection.create" }>["parameters"]
  > = {},
): ConnectionRequest => ({
  method: "connection.create",
  parameters: {
    commandId,
    configRootKind: "maia-managed",
    executor: "codex-cli",
    name: "codex-acme",
    ...overrides,
  },
});
