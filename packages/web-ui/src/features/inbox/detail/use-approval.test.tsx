import { Effect, Queue } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { scriptedReads } from "../../../testing/scripted-reads.js";
import {
  answerWith,
  type Script,
} from "../../../testing/scripted-transport.js";
import type { Wake } from "../decision/index.js";
import {
  decided,
  makeApproval,
  showReply,
} from "../testing/approval-fixtures.js";

import { type ApprovalState, followApproval } from "./use-approval.js";

const step = Effect.andThen(TestClock.adjust("100 millis"), Effect.yieldNow);

const wait = (seconds: number) =>
  Effect.forEach(Array.from({ length: seconds * 10 }), () => step, {
    discard: true,
  });

const approval = makeApproval(1);

/** Follows one request of a scripted Node for `seconds`, waking the read once at `wakeAt` seconds when given. */
const follow = async (script: Script, seconds: number, wakeAt?: number) => {
  const { client, requests } = scriptedReads(answerWith(script));
  const seen: ApprovalState[] = [];
  await Effect.runPromise(
    Effect.gen(function* () {
      const wakeups = yield* Queue.sliding<Wake>(1);
      yield* Effect.forkScoped(
        followApproval(client, approval.approvalId, {
          emit: (state) => {
            seen.push(state);
          },
          wakeups,
        }),
      );
      if (wakeAt === undefined) {
        yield* wait(seconds);
        return;
      }
      yield* wait(wakeAt);
      Queue.offerUnsafe(wakeups, "wake");
      yield* wait(seconds - wakeAt);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
  return {
    requests: requests.filter(({ method }) => method === "approval.show"),
    seen,
  };
};

const statuses = (seen: readonly ApprovalState[]) =>
  seen.map(({ status }) => status);

describe("the read of one request", () => {
  it("reports loading, then the request as the Node holds it", async () => {
    const { requests, seen } = await follow(
      { "approval.show": showReply(approval) },
      5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready"]);
    expect(seen[1]).toEqual({ status: "ready", value: approval });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.parameters).toEqual({
      approvalId: approval.approvalId,
    });
  });

  it("does not poll: it reads once however long it stays open", async () => {
    const { requests } = await follow(
      { "approval.show": showReply(approval) },
      120,
    );
    expect(requests).toHaveLength(1);
  });

  it("reads again each time it is woken, and shows what the Node holds then", async () => {
    const settled = decided(approval, "approved");
    const { requests, seen } = await follow(
      { "approval.show": [showReply(approval), showReply(settled)] },
      10,
      3,
    );
    expect(requests).toHaveLength(2);
    expect(statuses(seen)).toEqual(["loading", "ready", "ready"]);
    expect(seen[2]).toEqual({ status: "ready", value: settled });
  });
});

describe("the read of one request that fails", () => {
  it("says a request the Node does not hold is not found", async () => {
    const { seen } = await follow(
      { "approval.show": { refusal: "resource_not_found" } },
      5,
    );
    expect(statuses(seen)).toEqual(["loading", "not_found"]);
  });

  it.each([
    [{ refusal: "unsupported_method" }, "unavailable"],
    [{ refusal: "role_denied" }, "denied"],
    [{ silence: true }, "offline"],
  ] as const)("reports %j as %s", async (answer, fault) => {
    const { seen } = await follow({ "approval.show": answer }, 5);
    expect(statuses(seen)).toEqual(["loading", fault]);
  });

  it("reads again when woken after a failed read", async () => {
    const { seen } = await follow(
      { "approval.show": [{ silence: true }, showReply(approval)] },
      10,
      3,
    );
    expect(statuses(seen)).toEqual(["loading", "offline", "ready"]);
  });
});
