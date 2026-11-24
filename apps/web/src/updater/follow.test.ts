import type { NodeUpdateShowResult } from "@maiaos/sdk";
import { Deferred, Effect, Fiber, Layer, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import type { Put } from "../host";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../testing/fake-page";

import type { UpdateFailure } from "./failure";
import {
  LOADING_VIEW,
  makeUpdatesResource,
  pass,
  POLL_EVERY,
  readUpdater,
  type UpdatesView,
} from "./follow";

const SHOW: NodeUpdateShowResult = {
  method: "node.update.show",
  nodes: [
    { name: "here", reachedAt: "2026-11-24T10:00:00.000Z", version: "0.4.0" },
  ],
  paused: false,
  revision: "1",
};

const GONE: UpdateFailure = { kind: "unreachable" };
const DENIED: UpdateFailure = { kind: "denied", text: "Not for this role." };

/** A held view, the put that changes it, and every view it took on. */
const held = (start: UpdatesView = LOADING_VIEW) => {
  const seen: UpdatesView[] = [];
  let view = start;
  const put: Put<UpdatesView> = (update) => {
    view = update(view);
    seen.push(view);
  };
  return { now: () => view, put, seen };
};

/** A read that fails with each of `failures` in turn, then answers; `calls` counts the tries. */
const readAfter = (failures: readonly UpdateFailure[]) => {
  const state = { calls: 0 };
  const read = Effect.suspend(() => {
    const failure = failures[state.calls];
    state.calls += 1;
    return failure === undefined ? Effect.succeed(SHOW) : Effect.fail(failure);
  });
  return { calls: () => state.calls, read };
};

/** Runs a program on a test clock, over a connection that the stubbed reads never use. */
const withTestClock = <TValue>(
  program: Effect.Effect<TValue, never, Connection>,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(
        Layer.mergeAll(
          TestClock.layer(),
          Layer.succeed(
            Connection,
            makeConnection(fakePage(() => Response.json({})).platform),
          ),
        ),
      ),
    ),
  );

describe("one pass over the updater", () => {
  it("shows the state the Node gave", async () => {
    const { now, put } = held();
    await withTestClock(pass(readAfter([]).read, put));
    expect(now()).toStrictEqual({ show: SHOW, status: "ready" });
  });

  it("shows Node restarting while the Node does not answer, then recovers with no reload", async () => {
    const { calls, read } = readAfter([GONE, GONE]);
    const { now, put, seen } = held();
    await withTestClock(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(pass(read, put), {
          startImmediately: true,
        });
        yield* TestClock.adjust("3 seconds");
        yield* Fiber.join(fiber);
      }),
    );
    expect(seen.map(({ status }) => status)).toStrictEqual([
      "restarting",
      "restarting",
      "ready",
    ]);
    expect(now()).toStrictEqual({ show: SHOW, status: "ready" });
    expect(calls()).toBe(3);
  });

  it("stops after the bound and shows the plain failure, which the next pass keeps while the Node stays away", async () => {
    const { calls, read } = readAfter(Array.from({ length: 100 }, () => GONE));
    const { now, put, seen } = held();
    await withTestClock(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(pass(read, put), {
          startImmediately: true,
        });
        yield* TestClock.adjust("2 minutes");
        yield* Fiber.join(fiber);
      }),
    );
    expect(now()).toStrictEqual({ failure: GONE, status: "failed" });
    const tries = calls();
    expect(tries).toBeGreaterThan(5);
    expect(tries).toBeLessThan(30);
    expect(seen[0]?.status).toBe("restarting");

    const next = held(now());
    await withTestClock(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(pass(read, next.put), {
          startImmediately: true,
        });
        yield* TestClock.adjust("2 minutes");
        yield* Fiber.join(fiber);
      }),
    );
    expect(next.seen.map(({ status }) => status)).not.toContain("restarting");
    expect(next.now()).toStrictEqual({ failure: GONE, status: "failed" });
  });

  it("does not retry a refusal: the Node is up and said no", async () => {
    const { calls, read } = readAfter([DENIED]);
    const { now, put } = held();
    await withTestClock(pass(read, put));
    expect(now()).toStrictEqual({ failure: DENIED, status: "failed" });
    expect(calls()).toBe(1);
  });
});

const PAGE_RUNTIMES: ManagedRuntime.ManagedRuntime<Connection, never>[] = [];

/** A runtime whose Node answers each request with `answer`. */
const runtimeOver = (answer: (sent: Sent) => Response) => {
  const runtime = ManagedRuntime.make(
    Layer.succeed(Connection, makeConnection(fakePage(answer).platform)),
  );
  PAGE_RUNTIMES.push(runtime);
  return runtime;
};

afterAll(async () => {
  await Promise.all(PAGE_RUNTIMES.map((runtime) => runtime.dispose()));
});

const failureOf = (answer: (sent: Sent) => Response) =>
  runtimeOver(answer).runPromise(Effect.flip(readUpdater));

describe("a read of node.update.show over the connection", () => {
  it("gives the updater's answer", async () => {
    expect(
      await runtimeOver((sent) => succeeded(sent, SHOW)).runPromise(
        readUpdater,
      ),
    ).toStrictEqual(SHOW);
  });

  it("reads a refusal of the role as denied, in the Node's words", async () => {
    expect(
      await failureOf((sent) =>
        failedWith(
          sent,
          { code: "role_denied", message: "The reader role may not do this." },
          403,
        ),
      ),
    ).toStrictEqual({
      kind: "denied",
      text: "The reader role may not do this.",
    });
  });

  it("reads another typed answer as refused", async () => {
    expect(
      await failureOf((sent) =>
        failedWith(sent, { code: "storage_conflict", message: "Stale." }),
      ),
    ).toStrictEqual({ kind: "refused", text: "Stale." });
  });

  it("reads a gateway page, which the front serves while the Node restarts, as a Node that did not answer", async () => {
    expect(
      await failureOf(
        () => new Response("<html>Bad gateway</html>", { status: 502 }),
      ),
    ).toStrictEqual(GONE);
  });
});

describe("the followed updater state", () => {
  it("reads every five seconds, and becomes ready with the Node's answer", async () => {
    expect(POLL_EVERY).toBe("5 seconds");
    const resource = makeUpdatesResource(
      runtimeOver(() => Response.json({}, { status: 500 })),
      Effect.succeed(SHOW),
    );
    expect(resource.current()).toBe(LOADING_VIEW);
    const first = Deferred.makeUnsafe<UpdatesView>();
    const unsubscribe = resource.subscribe(() => {
      const now = resource.current();
      if (now.status !== "loading")
        Deferred.doneUnsafe(first, Effect.succeed(now));
    });
    expect(await Effect.runPromise(Deferred.await(first))).toStrictEqual({
      show: SHOW,
      status: "ready",
    });
    unsubscribe();
    expect(resource.current()).toBe(LOADING_VIEW);
  });

  it("shows a bug in the read as a Node that did not answer", async () => {
    const resource = makeUpdatesResource(
      runtimeOver(() => Response.json({}, { status: 500 })),
      Effect.die(new Error("a bug")),
    );
    const first = Deferred.makeUnsafe<UpdatesView>();
    const unsubscribe = resource.subscribe(() => {
      const now = resource.current();
      if (now.status !== "loading")
        Deferred.doneUnsafe(first, Effect.succeed(now));
    });
    expect(await Effect.runPromise(Deferred.await(first))).toStrictEqual({
      failure: GONE,
      status: "failed",
    });
    unsubscribe();
  });
});
