import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { RemoteInstallError } from "./error.js";
import {
  checkSessionsBack,
  describeLost,
  liveSessions,
  recoverByRollback,
  rollsBack,
} from "./recovery.js";

const RELEASES = { from: "0.2.0-new", to: "0.1.0-old" } as const;

const notReady = new RemoteInstallError({
  code: "not_ready",
  message: "maia-node.service did not become ready.",
  remedy: "run rollback",
});

describe("Sessions an update must bring back", () => {
  it("lists the Sessions that were alive and ignores settled ones", () => {
    const listed = new Map([
      ["a", "running"],
      ["b", "idle"],
      ["c", "stopped"],
      ["d", "failed"],
      ["e", "waiting-approval"],
    ]);
    expect(liveSessions(listed)).toEqual(["a", "b", "e"]);
  });

  it("accepts Sessions that kept their IDs and states", () => {
    expect(
      checkSessionsBack(
        ["a", "b"],
        new Map([
          ["a", "running"],
          ["b", "idle"],
        ]),
      ),
    ).toEqual({ _tag: "Back" });
  });

  it("waits for a Session that is still recovering", () => {
    expect(
      checkSessionsBack(
        ["a", "b"],
        new Map([
          ["a", "recovering"],
          ["b", "idle"],
        ]),
      ),
    ).toEqual({ _tag: "Settling", pending: ["a"] });
  });

  it("loses a Session that is missing, failed or stopped, even while another recovers", () => {
    const check = checkSessionsBack(
      ["a", "b", "c", "d"],
      new Map([
        ["a", "failed"],
        ["b", "stopped"],
        ["c", "recovering"],
      ]),
    );
    expect(check).toEqual({
      _tag: "Lost",
      problems: ["a is failed", "b is stopped", "d is no longer alive"],
    });
  });

  it("names at most five lost Sessions", () => {
    const text = describeLost(
      ["1", "2", "3", "4", "5", "6", "7"].map((id) => `${id} is failed`),
    );
    expect(text).toContain("5 is failed; and 2 more");
    expect(text).not.toContain("6 is failed");
  });
});

describe("rolling back a release that is not healthy", () => {
  const ok = Effect.succeed("up");
  const rollbackTo = Effect.succeed({ to: "0.1.0-old" });

  it("leaves a healthy update alone and does not roll back", async () => {
    let rollbacks = 0;
    const result = await Effect.runPromise(
      recoverByRollback(
        ok,
        Effect.sync(() => {
          rollbacks += 1;
          return { to: "x" };
        }),
        RELEASES,
      ),
    );
    expect(result).toBe("up");
    expect(rollbacks).toBe(0);
  });

  it("rolls back on a failed ready check and reports it as rolled back", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        recoverByRollback(Effect.fail(notReady), rollbackTo, RELEASES),
      ),
    );
    expect(error.code).toBe("rolled_back");
    expect(error.message).toContain("0.1.0-old");
    expect(error.detail).toBe(notReady.message);
  });

  it("keeps the original failure and adds the rollback's when that fails too", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        recoverByRollback(
          Effect.fail(notReady),
          Effect.fail(
            new RemoteInstallError({
              code: "not_ready",
              message: "the old release is not ready either",
            }),
          ),
          RELEASES,
        ),
      ),
    );
    expect(error.code).toBe("not_ready");
    expect(error.message).toBe(notReady.message);
    expect(error.detail).toContain("the old release is not ready either");
    expect(error.remedy).toContain("0.1.0-old is active but unhealthy");
    expect(error.remedy).toContain("only while 0.2.0-new is still active");
  });

  it("never rolls back for a failure that is not a readiness failure", async () => {
    let rollbacks = 0;
    const failure = new RemoteInstallError({
      code: "step_failed",
      message: "upload failed",
    });
    const error = await Effect.runPromise(
      Effect.flip(
        recoverByRollback(
          Effect.fail(failure),
          Effect.sync(() => {
            rollbacks += 1;
            return { to: "x" };
          }),
          RELEASES,
        ),
      ),
    );
    expect(error).toBe(failure);
    expect(rollbacks).toBe(0);
  });
});

describe("which failures call for a rollback", () => {
  it("rolls back a failed start but not a host setting the old release shares", () => {
    expect(rollsBack(notReady)).toBe(true);
    expect(
      rollsBack(
        new RemoteInstallError({ code: "reboot_unsafe", message: "no linger" }),
      ),
    ).toBe(false);
  });
});
