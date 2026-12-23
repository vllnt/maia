import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  listed,
  projectRecord,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../testing/fake-page";
import { agentRecordOf } from "../testing/records";

import {
  isUnreachableRefresh,
  makeReadCache,
  readSnapshot,
  snapshotOf,
} from "./read";
import { hex, pageOf, requestOf } from "./testing/read-fixture";

const AT = "2026-11-23T08:00:00.000Z";

/** A Node with one Session whose latest turn failed, and the turn's reason. */
const failedTurn = (sent: Sent) => {
  switch (requestOf(sent).method) {
    case "project.list":
      return listed(sent, "project.list", [
        projectRecord("project_one", "One"),
      ]);
    case "session.list":
      return listed(sent, "session.list", [
        sessionRecord("session_one", {
          latestTurnId: "turn_one",
          latestTurnState: "failed",
          status: "error",
        }),
      ]);
    case "turn.show":
      return succeeded(sent, {
        method: "turn.show",
        turn: {
          createdAt: AT,
          failure: {
            code: "worker_start_failed",
            message: "The worker failed the turn.",
          },
          failureReason: "runtime_failed",
          id: "turn_one",
          input: { text: "Run it", type: "text" },
          revision: "2",
          schemaVersion: 1,
          sessionId: "session_one",
          sessionRevision: "3",
          state: "failed",
          updatedAt: AT,
        },
      });
    default:
      return failedWith(sent, { code: "not_found", message: "None." }, 404);
  }
};

describe("readSnapshot's turn words", () => {
  it("reads why the latest turn failed, for the Failed notice", async () => {
    const page = fakePage(failedTurn);
    const live = await Effect.runPromise(
      readSnapshot(makeReadCache()).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(live.results.get("turn_one")).toEqual({
      code: "worker_start_failed",
      message: "The worker failed the turn.",
    });
  });
});

/**
 * A Node with one Project and one Agent whose `agents.list` answers
 * `answered` reads, then turns away (`busy`), fails (`failed`), stops
 * answering (`unanswered`) or refuses the role (`refused`).
 */
const agentsThatStop = (
  answered: number,
  then: "busy" | "failed" | "refused" | "unanswered" = "unanswered",
) => {
  let reads = 0;
  return (sent: Sent) => {
    switch (requestOf(sent).method) {
      case "project.list":
        return listed(sent, "project.list", [
          projectRecord("project_one", "One"),
        ]);
      case "session.list":
        return listed(sent, "session.list", []);
      case "agents.list":
        reads += 1;
        if (reads > answered && then === "busy")
          return failedWith(
            sent,
            {
              code: "saturated",
              message: "Busy.",
              saturation: "admission",
            },
            429,
          );
        if (reads > answered && then === "failed")
          return failedWith(
            sent,
            { code: "configuration_invalid", message: "Broken." },
            500,
          );
        if (reads > answered && then === "refused")
          return failedWith(
            sent,
            { code: "role_denied", message: "This role may not read Agents." },
            403,
          );
        if (reads > answered) throw new TypeError("Failed to fetch");
        return pageOf(sent, {
          count: 1,
          make: (index) => ({ ...agentRecordOf(), id: `agent_${hex(index)}` }),
          method: "agents.list",
        });
      default:
        return failedWith(sent, { code: "not_found", message: "None." }, 404);
    }
  };
};

describe("readSnapshot's optional parts", () => {
  it("keeps a part's last answer through a busy 429, and drops stale rows on failed, offline or refused refreshes", async () => {
    const busyPage = fakePage(agentsThatStop(1, "busy"));
    const busyRead = readSnapshot(makeReadCache());
    const [first, held] = await Effect.runPromise(
      Effect.gen(function* () {
        const before = yield* busyRead;
        // The connection shares an answer for 2 s; forgetting it sends the second snapshot to the Node.
        yield* (yield* Connection).forgetReads;
        return [before, yield* busyRead] as const;
      }).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(busyPage.platform)),
        ),
      ),
    );
    expect(first.agents).toHaveLength(1);
    expect(held.agents).toHaveLength(1);

    await Promise.all(
      (["unanswered", "failed", "refused"] as const).map(async (fault) => {
        const page = fakePage(agentsThatStop(1, fault));
        const read = readSnapshot(makeReadCache());
        const [before, after] = await Effect.runPromise(
          Effect.gen(function* () {
            const initial = yield* read;
            yield* (yield* Connection).forgetReads;
            return [initial, yield* read] as const;
          }).pipe(
            Effect.provide(
              Layer.succeed(Connection, makeConnection(page.platform)),
            ),
          ),
        );
        expect(before.agents, fault).toHaveLength(1);
        expect(after.agents, fault).toBeUndefined();
      }),
    );
  });

  it("marks failed and offline refreshes unreachable, never busy or clear ones", () => {
    expect(isUnreachableRefresh()).toBe(false);
    expect(isUnreachableRefresh("busy")).toBe(false);
    expect(isUnreachableRefresh("failed")).toBe(true);
    expect(isUnreachableRefresh("offline")).toBe(true);
  });

  it("holds no list past a sign-out: after the signed-out read, even a busy list is absent", async () => {
    const page = fakePage(agentsThatStop(1, "busy"));
    const cache = makeReadCache();
    const second = await Effect.runPromise(
      Effect.gen(function* () {
        yield* readSnapshot(cache);
        yield* snapshotOf(cache, false);
        yield* (yield* Connection).forgetReads;
        return yield* readSnapshot(cache);
      }).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(second.agents).toBeUndefined();
  });

  it("leaves a part absent while the Node never answered it", async () => {
    const page = fakePage(agentsThatStop(0));
    const live = await Effect.runPromise(
      readSnapshot(makeReadCache()).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(live.agents).toBeUndefined();
  });
});
