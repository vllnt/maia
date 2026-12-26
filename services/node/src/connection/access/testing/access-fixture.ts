import { Effect, Semaphore } from "effect";

import {
  makeMigratedTestDatabase,
  seedSessionTestProject,
} from "../../../testing/database/index.js";
import {
  type ConnectionRequest,
  type ConnectionResult,
  makeConnectionDatabaseOperations,
} from "../../index.js";

export const project = { id: "project_01", kind: "project" } as const;
export const workspace = { id: "container_01", kind: "workspace" } as const;
type Scope = {
  readonly id: string;
  readonly kind: "project" | "workspace";
};

const openDatabase = Effect.acquireRelease(
  Effect.sync(() => {
    const value = makeMigratedTestDatabase("1970-01-01T00:00:00.000Z");
    seedSessionTestProject(value, project.id);
    return value;
  }),
  (value) =>
    Effect.sync(() => {
      value.close();
    }),
);

export const accessFixture = Effect.gen(function* () {
  const database = yield* openDatabase;
  let id = 0;
  const operations = makeConnectionDatabaseOperations({
    accountsDirectory: "/private/maia/state/accounts",
    database,
    makeId: () => `connection_${String(++id)}`,
    semaphore: yield* Semaphore.make(1),
  });
  const run = (request: ConnectionRequest) =>
    operations.executeConnectionRequest("actor_local_user", request);
  yield* Effect.forEach(["codex-a", "codex-b", "codex-c"], (name) =>
    run({
      method: "connection.create",
      parameters: {
        commandId: `command_create_${name}`,
        configRootKind: "maia-managed",
        executor: "codex-cli",
        name,
      },
    }),
  );
  return { database, operations, run };
});
export type Fixture = Effect.Success<typeof accessFixture>;

export const grantParameters = (
  commandId: string,
  connectionId: string,
  grant: { readonly granted: boolean; readonly scope: Scope },
) => ({ commandId, connectionId, ...grant });
export const poolParameters = (
  commandId: string,
  scope: Scope,
  pool: {
    readonly members: readonly string[];
    readonly mode: "off" | "rotate" | "single";
  },
) => ({ commandId, scope, ...pool });

export const previewed = (result: ConnectionResult) => {
  if (
    result.method !== "connection.grant.set.preview" &&
    result.method !== "connection.pool.set.preview"
  )
    throw new Error("A preview was expected.");
  return result;
};

/** Previews and confirms one change; the confirmation repeats the preview's proof. */
export const changeGrant = (
  fixture: Fixture,
  input: ReturnType<typeof grantParameters>,
) =>
  Effect.gen(function* () {
    const preview = previewed(
      yield* fixture.run({
        method: "connection.grant.set.preview",
        parameters: input,
      }),
    );
    return yield* fixture.run({
      method: "connection.grant.set.confirm",
      parameters: {
        ...input,
        expectedRevision: preview.expectedRevision,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    });
  });
export const changePool = (
  fixture: Fixture,
  input: ReturnType<typeof poolParameters>,
) =>
  Effect.gen(function* () {
    const preview = previewed(
      yield* fixture.run({
        method: "connection.pool.set.preview",
        parameters: input,
      }),
    );
    return yield* fixture.run({
      method: "connection.pool.set.confirm",
      parameters: {
        ...input,
        expectedRevision: preview.expectedRevision,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    });
  });
export const listGrants = (
  fixture: Fixture,
  parameters: { afterCursor?: string; limit: number; scope?: Scope },
) => fixture.run({ method: "connection.grant.list", parameters });
export const listPools = (
  fixture: Fixture,
  parameters: { afterCursor?: string; limit: number; scope?: Scope },
) => fixture.run({ method: "connection.pool.list", parameters });

export const flipped = <TValue>(
  effect: Effect.Effect<TValue, { code: string }>,
) => Effect.map(Effect.flip(effect), (error) => error.code);
