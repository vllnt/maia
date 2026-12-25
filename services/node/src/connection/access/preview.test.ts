import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import type { ConnectionRequest } from "../index.js";

import {
  accessFixture,
  changeGrant,
  type Fixture,
  flipped,
  grantParameters,
  poolParameters,
  previewed,
  project,
} from "./testing/access-fixture.js";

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
