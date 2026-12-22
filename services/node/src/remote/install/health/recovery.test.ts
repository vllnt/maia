import { MaiaClientError } from "@maiaos/sdk";
import { BridgeError } from "@maiaos/sdk/node/effect";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { RemoteCommandError } from "../../command/index.js";
import { RemoteInstallError } from "../step/index.js";

import {
  checkSessionsBack,
  describeLost,
  liveSessions,
  readFailure,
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

const remote = (retryable: boolean) => ({
  remoteError: {
    code: "command_not_implemented",
    message: "The Node said no.",
    retryable,
  },
});

describe("the failure of a Session list read", () => {
  const cases: readonly (readonly [
    string,
    unknown,
    "not_ready" | "step_failed",
  ])[] = [
    [
      "a deadline",
      new MaiaClientError("deadline_exceeded", "Too slow."),
      "not_ready",
    ],
    [
      "an unknown outcome",
      new MaiaClientError("outcome_unknown", "Lost."),
      "not_ready",
    ],
    [
      "a saturated bridge",
      new MaiaClientError("saturated", "Full."),
      "not_ready",
    ],
    [
      "no Node behind the bridge",
      new BridgeError({ message: "host text", reason: "node_unavailable" }),
      "not_ready",
    ],
    [
      "a closed bridge",
      new BridgeError({ message: "host text", reason: "closed" }),
      "not_ready",
    ],
    [
      "a bridge deadline",
      new BridgeError({ message: "host text", reason: "deadline_exceeded" }),
      "not_ready",
    ],
    [
      "a command deadline",
      new RemoteCommandError({
        message: "host text",
        reason: "deadline_exceeded",
      }),
      "not_ready",
    ],
    [
      "a refusal",
      new MaiaClientError("remote_error", "Refused.", remote(false)),
      "step_failed",
    ],
    [
      "a refusal that claims it may retry",
      new MaiaClientError("remote_error", "Refused.", remote(true)),
      "step_failed",
    ],
    [
      "a synthesized transport failure",
      new MaiaClientError(
        "transport_failure",
        "Unknown frame code.",
        remote(true),
      ),
      "step_failed",
    ],
    [
      "a bridge transport failure",
      new MaiaClientError("transport_failure", "Closed under the request."),
      "step_failed",
    ],
    [
      "an invalid answer",
      new MaiaClientError("invalid_response", "Bad."),
      "step_failed",
    ],
    [
      "a bridge protocol mismatch",
      new BridgeError({ message: "host text", reason: "protocol_invalid" }),
      "step_failed",
    ],
    [
      "a command that did not start",
      new RemoteCommandError({ message: "host text", reason: "spawn_failed" }),
      "step_failed",
    ],
    ["an unknown failure", new Error("host text"), "step_failed"],
    ["a thrown string", "host text", "step_failed"],
  ];

  it.each(cases)("classifies %s", (_name, cause, code) => {
    const error = readFailure(cause);
    expect(error.code).toBe(code);
    expect(error.message).toContain("The Node did not list its Sessions (");
    expect(error.message).not.toContain("host text");
  });

  it("keeps the client error's code and message", () => {
    const error = readFailure(
      new MaiaClientError("remote_error", "Refused.", remote(false)),
    );
    expect(error.message).toBe(
      "The Node did not list its Sessions (remote_error: Refused.).",
    );
  });
});
