import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  accessFixture,
  changeGrant,
  changePool,
  flipped,
  grantParameters,
  poolParameters,
  project,
  workspace,
} from "./testing/access-fixture.js";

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
