import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { seedSessionTestProject } from "../../testing/database.js";
import {
  type ConnectionRequest,
  type ConnectionResult,
  makeConnectionDatabaseOperations,
} from "../index.js";

const project = { id: "project_01", kind: "project" } as const;
const workspace = { id: "container_01", kind: "workspace" } as const;
type Scope = {
  readonly id: string;
  readonly kind: "project" | "workspace";
};

const accessFixture = Effect.gen(function* () {
  const database = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const value = new DatabaseSync(":memory:");
      configureDatabase(value);
      applyMigrations(value, LATEST_SCHEMA_VERSION, "1970-01-01T00:00:00.000Z");
      seedSessionTestProject(value, project.id);
      return value;
    }),
    (value) =>
      Effect.sync(() => {
        value.close();
      }),
  );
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
type Fixture = Effect.Success<typeof accessFixture>;

const grantParameters = (
  commandId: string,
  connectionId: string,
  grant: { readonly granted: boolean; readonly scope: Scope },
) => ({ commandId, connectionId, ...grant });
const poolParameters = (
  commandId: string,
  scope: Scope,
  pool: {
    readonly members: readonly string[];
    readonly mode: "off" | "rotate" | "single";
  },
) => ({ commandId, scope, ...pool });

const previewed = (result: ConnectionResult) => {
  if (
    result.method !== "connection.grant.set.preview" &&
    result.method !== "connection.pool.set.preview"
  )
    throw new Error("A preview was expected.");
  return result;
};

/** Previews and confirms one change; the confirmation repeats the preview's proof. */
const changeGrant = (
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
const changePool = (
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
const listGrants = (
  fixture: Fixture,
  parameters: { afterCursor?: string; limit: number; scope?: Scope },
) => fixture.run({ method: "connection.grant.list", parameters });
const listPools = (
  fixture: Fixture,
  parameters: { afterCursor?: string; limit: number; scope?: Scope },
) => fixture.run({ method: "connection.pool.list", parameters });

const flipped = <TValue>(effect: Effect.Effect<TValue, { code: string }>) =>
  Effect.map(Effect.flip(effect), (error) => error.code);

it.effect("grants, revokes and grants again with alternating revisions", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    const granted = yield* changeGrant(
      fixture,
      grantParameters("command_g1", "connection_1", {
        granted: true,
        scope: project,
      }),
    );
    expect(granted).toMatchObject({
      delivery: "new",
      expectedRevision: "0",
      grant: { connectionId: "connection_1", revision: "1", state: "active" },
      method: "connection.grant.set.confirm",
      receipt: {
        aggregateRevision: "1",
        target: { type: "connection_grant" },
      },
    });
    const revoked = yield* changeGrant(
      fixture,
      grantParameters("command_g2", "connection_1", {
        granted: false,
        scope: project,
      }),
    );
    expect(revoked).toMatchObject({
      expectedRevision: "1",
      grant: { revision: "2", state: "revoked" },
    });
    const again = yield* changeGrant(
      fixture,
      grantParameters("command_g3", "connection_1", {
        granted: true,
        scope: project,
      }),
    );
    expect(again).toMatchObject({ grant: { revision: "3", state: "active" } });
    const listed = yield* listGrants(fixture, { limit: 10 });
    expect(listed).toMatchObject({
      items: [{ revision: "3", scope: project, state: "active" }],
    });
    const events = fixture.database
      .prepare(
        "SELECT count(*) AS n FROM domain_events WHERE event_type = 'connection.grant.changed'",
      )
      .get();
    expect(events?.n).toBe(3);
  }).pipe(Effect.scoped),
);

it.effect("replays an exact confirmation and refuses a reused command id", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    const input = grantParameters("command_g1", "connection_1", {
      granted: true,
      scope: project,
    });
    const preview = previewed(
      yield* fixture.run({
        method: "connection.grant.set.preview",
        parameters: input,
      }),
    );
    const confirm: ConnectionRequest = {
      method: "connection.grant.set.confirm",
      parameters: {
        ...input,
        expectedRevision: preview.expectedRevision,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    };
    const first = yield* fixture.run(confirm);
    const replay = yield* fixture.run(confirm);
    expect(replay).toEqual({ ...first, delivery: "duplicate" });
    expect(
      yield* flipped(
        fixture.run({
          method: "connection.grant.set.preview",
          parameters: { ...input, granted: false },
        }),
      ),
    ).toBe("storage_conflict");
  }).pipe(Effect.scoped),
);

it.effect("refuses a request for the state a grant already has", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    expect(
      yield* flipped(
        changeGrant(
          fixture,
          grantParameters("command_g0", "connection_1", {
            granted: false,
            scope: project,
          }),
        ),
      ),
    ).toBe("storage_conflict");
    yield* changeGrant(
      fixture,
      grantParameters("command_g1", "connection_1", {
        granted: true,
        scope: project,
      }),
    );
    expect(
      yield* flipped(
        changeGrant(
          fixture,
          grantParameters("command_g2", "connection_1", {
            granted: true,
            scope: project,
          }),
        ),
      ),
    ).toBe("storage_conflict");
    expect(
      yield* flipped(
        changeGrant(
          fixture,
          grantParameters("command_g3", "connection_missing", {
            granted: true,
            scope: project,
          }),
        ),
      ),
    ).toBe("resource_not_found");
    expect(
      yield* flipped(
        changeGrant(
          fixture,
          grantParameters("command_g4", "connection_1", {
            granted: true,
            scope: { id: "project_missing", kind: "project" },
          }),
        ),
      ),
    ).toBe("resource_not_found");
  }).pipe(Effect.scoped),
);

it.effect("fails closed on a wrong, changed, reused or expired proof", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    const input = grantParameters("command_g1", "connection_1", {
      granted: true,
      scope: project,
    });
    const preview = previewed(
      yield* fixture.run({
        method: "connection.grant.set.preview",
        parameters: input,
      }),
    );
    const confirm = (
      overrides: Record<string, unknown>,
    ): ConnectionRequest => ({
      method: "connection.grant.set.confirm",
      parameters: {
        ...input,
        expectedRevision: preview.expectedRevision,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
        ...overrides,
      },
    });
    expect(
      yield* flipped(fixture.run(confirm({ proof: "x".repeat(43) }))),
    ).toBe("storage_conflict");
    expect(
      yield* flipped(fixture.run(confirm({ connectionId: "connection_2" }))),
    ).toBe("storage_conflict");
    yield* TestClock.adjust("31 seconds");
    expect(yield* flipped(fixture.run(confirm({})))).toBe("storage_conflict");
    const fresh = grantParameters("command_g2", "connection_1", {
      granted: true,
      scope: project,
    });
    yield* changeGrant(fixture, fresh);
    expect(
      yield* flipped(fixture.run(confirm({ commandId: "command_g2" }))),
    ).toBe("storage_conflict");
  }).pipe(Effect.scoped),
);

it.effect("refuses a confirmation after another change won the revision", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    const slow = grantParameters("command_slow", "connection_1", {
      granted: true,
      scope: project,
    });
    const preview = previewed(
      yield* fixture.run({
        method: "connection.grant.set.preview",
        parameters: slow,
      }),
    );
    yield* changeGrant(
      fixture,
      grantParameters("command_fast", "connection_1", {
        granted: true,
        scope: project,
      }),
    );
    expect(
      yield* flipped(
        fixture.run({
          method: "connection.grant.set.confirm",
          parameters: {
            ...slow,
            expectedRevision: preview.expectedRevision,
            inputDigest: preview.inputDigest,
            proof: preview.proof,
          },
        }),
      ),
    ).toBe("storage_conflict");
  }).pipe(Effect.scoped),
);

it.effect("pools only accounts granted to the pool's own scope", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    yield* changeGrant(
      fixture,
      grantParameters("command_g1", "connection_2", {
        granted: true,
        scope: project,
      }),
    );
    yield* changeGrant(
      fixture,
      grantParameters("command_g2", "connection_1", {
        granted: true,
        scope: project,
      }),
    );
    expect(
      yield* flipped(
        changePool(
          fixture,
          poolParameters("command_p0", project, {
            members: ["connection_1", "connection_3"],
            mode: "rotate",
          }),
        ),
      ),
    ).toBe("storage_conflict");
    expect(
      yield* flipped(
        changePool(
          fixture,
          poolParameters("command_p1", workspace, {
            members: ["connection_1"],
            mode: "single",
          }),
        ),
      ),
    ).toBe("storage_conflict");
    const rotate = yield* changePool(
      fixture,
      poolParameters("command_p2", project, {
        members: ["connection_2", "connection_1"],
        mode: "rotate",
      }),
    );
    expect(rotate).toMatchObject({
      method: "connection.pool.set.confirm",
      pool: {
        members: ["connection_1", "connection_2"],
        mode: "rotate",
        revision: "1",
      },
      receipt: { target: { type: "connection_pool" } },
    });
  }).pipe(Effect.scoped),
);

it.effect("changes a pool to single or off and refuses a no-op", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    expect(
      yield* flipped(
        changePool(
          fixture,
          poolParameters("command_p0", project, { members: [], mode: "off" }),
        ),
      ),
    ).toBe("storage_conflict");
    yield* changeGrant(
      fixture,
      grantParameters("command_g1", "connection_1", {
        granted: true,
        scope: project,
      }),
    );
    yield* changePool(
      fixture,
      poolParameters("command_p1", project, {
        members: ["connection_1"],
        mode: "rotate",
      }),
    );
    const single = yield* changePool(
      fixture,
      poolParameters("command_p2", project, {
        members: ["connection_1"],
        mode: "single",
      }),
    );
    expect(single).toMatchObject({ pool: { mode: "single", revision: "2" } });
    expect(
      yield* flipped(
        changePool(
          fixture,
          poolParameters("command_p3", project, {
            members: ["connection_1"],
            mode: "single",
          }),
        ),
      ),
    ).toBe("storage_conflict");
    const off = yield* changePool(
      fixture,
      poolParameters("command_p4", project, { members: [], mode: "off" }),
    );
    expect(off).toMatchObject({
      pool: { members: [], mode: "off", revision: "3" },
    });
    expect(
      yield* flipped(
        fixture.run({
          method: "connection.pool.set.preview",
          parameters: poolParameters("command_p5", project, {
            members: ["connection_1", "connection_2"],
            mode: "single",
          }),
        }),
      ),
    ).toBe("frame_invalid");
  }).pipe(Effect.scoped),
);

it.effect("keeps a pooled account granted until the pool drops it", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    yield* Effect.forEach(
      ["connection_1", "connection_2"],
      (connectionId, index) =>
        changeGrant(
          fixture,
          grantParameters(`command_g${String(index)}`, connectionId, {
            granted: true,
            scope: project,
          }),
        ),
    );
    yield* changePool(
      fixture,
      poolParameters("command_p1", project, {
        members: ["connection_1", "connection_2"],
        mode: "rotate",
      }),
    );
    const revoke = grantParameters("command_r1", "connection_1", {
      granted: false,
      scope: project,
    });
    expect(yield* flipped(changeGrant(fixture, revoke))).toBe(
      "storage_conflict",
    );
    yield* changePool(
      fixture,
      poolParameters("command_p2", project, {
        members: ["connection_2"],
        mode: "single",
      }),
    );
    expect(yield* changeGrant(fixture, revoke)).toMatchObject({
      grant: { state: "revoked" },
    });
  }).pipe(Effect.scoped),
);

it.effect("pages and filters the grant and pool lists", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    yield* Effect.forEach([project, workspace], (scope, index) =>
      changeGrant(
        fixture,
        grantParameters(`command_g${String(index)}`, "connection_1", {
          granted: true,
          scope,
        }),
      ),
    );
    yield* changePool(
      fixture,
      poolParameters("command_pp", project, {
        members: ["connection_1"],
        mode: "single",
      }),
    );
    yield* changePool(
      fixture,
      poolParameters("command_pw", workspace, {
        members: ["connection_1"],
        mode: "single",
      }),
    );
    const first = yield* listGrants(fixture, { limit: 1 });
    if (
      first.method !== "connection.grant.list" ||
      first.nextCursor === undefined
    )
      throw new Error("A first page with a cursor was expected.");
    expect(first.items).toMatchObject([{ scope: project }]);
    const second = yield* listGrants(fixture, {
      afterCursor: first.nextCursor,
      limit: 1,
    });
    expect(second).toMatchObject({ items: [{ scope: workspace }] });
    expect(second).not.toHaveProperty("nextCursor");
    expect(
      yield* flipped(listGrants(fixture, { afterCursor: "oops", limit: 1 })),
    ).toBe("storage_conflict");
    // Past SQLite's signed 64-bit range: an invalid cursor, not a storage failure.
    const beyondSqlite = "cursor_9999999999999999999";
    expect(
      yield* flipped(
        listGrants(fixture, { afterCursor: beyondSqlite, limit: 1 }),
      ),
    ).toBe("storage_conflict");
    expect(
      yield* flipped(
        listPools(fixture, { afterCursor: beyondSqlite, limit: 1 }),
      ),
    ).toBe("storage_conflict");
    const scoped = yield* listPools(fixture, { limit: 10, scope: workspace });
    expect(scoped).toMatchObject({
      items: [{ mode: "single", scope: workspace }],
    });
  }).pipe(Effect.scoped),
);

const openPreviews = (fixture: Fixture): number =>
  Number(
    fixture.database
      .prepare("SELECT count(*) AS n FROM connection_access_previews")
      .get()?.n,
  );

const grantPreview = (
  input: ReturnType<typeof grantParameters>,
): ConnectionRequest => ({
  method: "connection.grant.set.preview",
  parameters: input,
});

const confirmationOf = (
  input: ReturnType<typeof grantParameters>,
  preview: ReturnType<typeof previewed>,
): ConnectionRequest => ({
  method: "connection.grant.set.confirm",
  parameters: {
    ...input,
    expectedRevision: preview.expectedRevision,
    inputDigest: preview.inputDigest,
    proof: preview.proof,
  },
});

it.effect(
  "replays a retried preview with a fresh proof and the same expiry",
  () =>
    Effect.gen(function* () {
      const fixture = yield* accessFixture;
      const input = grantParameters("command_retry", "connection_1", {
        granted: true,
        scope: project,
      });
      const first = previewed(yield* fixture.run(grantPreview(input)));
      yield* TestClock.adjust("10 seconds");
      const retry = previewed(yield* fixture.run(grantPreview(input)));
      expect(retry).toMatchObject({
        expiresAt: first.expiresAt,
        inputDigest: first.inputDigest,
        issuedAt: first.issuedAt,
      });
      expect(retry.proof).not.toBe(first.proof);
      expect(openPreviews(fixture)).toBe(1);
      expect(yield* flipped(fixture.run(confirmationOf(input, first)))).toBe(
        "storage_conflict",
      );
      expect(yield* fixture.run(confirmationOf(input, retry))).toMatchObject({
        grant: { state: "active" },
      });
    }).pipe(Effect.scoped),
);

it.effect("opens a new window for a retry after the preview expired", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    const input = grantParameters("command_late", "connection_1", {
      granted: true,
      scope: project,
    });
    const first = previewed(yield* fixture.run(grantPreview(input)));
    yield* TestClock.adjust("31 seconds");
    const late = previewed(yield* fixture.run(grantPreview(input)));
    expect(late.issuedAt > first.expiresAt).toBe(true);
    expect(late.expiresAt > first.expiresAt).toBe(true);
    expect(openPreviews(fixture)).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect(
  "refuses a pending command ID reused for another request or actor",
  () =>
    Effect.gen(function* () {
      const fixture = yield* accessFixture;
      const input = grantParameters("command_held", "connection_1", {
        granted: true,
        scope: project,
      });
      const first = previewed(yield* fixture.run(grantPreview(input)));
      const otherConnection = yield* Effect.flip(
        fixture.run(grantPreview({ ...input, connectionId: "connection_2" })),
      );
      const otherActor = yield* Effect.flip(
        fixture.operations.executeConnectionRequest(
          "actor_other",
          grantPreview(input),
        ),
      );
      expect([otherConnection.code, otherActor.code]).toEqual([
        "storage_conflict",
        "storage_conflict",
      ]);
      expect(otherConnection.message).toContain("different request");
      expect(otherActor.message).toContain("different request");
      expect(openPreviews(fixture)).toBe(1);
      expect(yield* fixture.run(confirmationOf(input, first))).toMatchObject({
        grant: { connectionId: "connection_1" },
      });
    }).pipe(Effect.scoped),
);

it.effect("keeps one row however often a preview is retried", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    const input = grantParameters("command_storm", "connection_1", {
      granted: true,
      scope: project,
    });
    yield* Effect.forEach(
      Array.from({ length: 300 }, () => grantPreview(input)),
      (request) => fixture.run(request),
      { discard: true },
    );
    expect(openPreviews(fixture)).toBe(1);
    const other = grantParameters("command_other", "connection_2", {
      granted: true,
      scope: project,
    });
    previewed(yield* fixture.run(grantPreview(other)));
    expect(openPreviews(fixture)).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect("drops a pending pool preview's rows the same way", () =>
  Effect.gen(function* () {
    const fixture = yield* accessFixture;
    yield* changeGrant(
      fixture,
      grantParameters("command_pg", "connection_1", {
        granted: true,
        scope: project,
      }),
    );
    const input = poolParameters("command_pool_retry", project, {
      members: ["connection_1"],
      mode: "single",
    });
    const request: ConnectionRequest = {
      method: "connection.pool.set.preview",
      parameters: input,
    };
    const first = previewed(yield* fixture.run(request));
    const retry = previewed(yield* fixture.run(request));
    expect(retry.expiresAt).toBe(first.expiresAt);
    expect(retry.proof).not.toBe(first.proof);
    expect(openPreviews(fixture)).toBe(1);
  }).pipe(Effect.scoped),
);
