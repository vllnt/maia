import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect } from "vitest";

import {
  localHostLayer,
  makeTestHome,
  removeTestHome,
  type TestHome,
} from "../../testing/host.js";

import { unitIsActive } from "./unit.js";

describe("readiness over the bridge", () => {
  let home: TestHome;

  beforeAll(async () => {
    home = await makeTestHome();
  });

  afterAll(async () => {
    await removeTestHome(home);
  });

  it.live(
    "reads a stopped and a running unit, and refuses a unit whose state systemd did not report",
    () =>
      Effect.gen(function* () {
        const unit = "maia-node-dev-test.service";
        const check = (state: string) =>
          unitIsActive(unit).pipe(
            Effect.provide(
              localHostLayer({
                ...home,
                environment: {
                  ...home.environment,
                  ["MAIA_FAKE_ACTIVE_STATE"]: state,
                },
              }),
            ),
          );
        expect(yield* check("active")).toBe(true);
        expect(yield* check("inactive")).toBe(false);
        const error = yield* Effect.flip(check("unknown"));
        expect(error.message).toContain("did not report whether");
      }),
    30_000,
  );

  it.live(
    "fails the service-state step when systemctl show fails",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          unitIsActive("maia-node-dev-test.service").pipe(
            Effect.provide(
              localHostLayer({
                ...home,
                environment: {
                  ...home.environment,
                  ["MAIA_FAKE_FAIL"]: "show",
                },
              }),
            ),
          ),
        );
        expect(error.code).toBe("step_failed");
        expect(error.message).not.toContain("did not report whether");
      }),
    30_000,
  );
});
