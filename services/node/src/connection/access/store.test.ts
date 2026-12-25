import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import type { ConnectionRequest } from "../index.js";

import {
  accessFixture,
  changeGrant,
  changePool,
  flipped,
  grantParameters,
  listGrants,
  listPools,
  poolParameters,
  previewed,
  project,
  workspace,
} from "./testing/access-fixture.js";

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
