import { Deferred, Effect, Layer, ManagedRuntime } from "effect";
import { afterAll, describe, expect, it } from "vitest";

import type { Fault } from "../../connection";

import type { Loaded } from "./resource";
import { followedResource } from "./use-resource";

const runtime = ManagedRuntime.make(Layer.empty);

afterAll(async () => {
  await runtime.dispose();
});

/**
 * The state of a followed read that answers 1, then fails with `fault` on
 * its refresh, with the settings a screen passes.
 */
const afterOneRefresh = async (
  fault: Fault,
  settings: { readonly retried?: (fault: Fault) => boolean } = {},
) => {
  let reads = 0;
  const program = Effect.suspend(() => {
    reads += 1;
    return reads === 1 ? Effect.succeed(reads) : Effect.fail(fault);
  });
  const resource = followedResource(runtime, program, {
    ...settings,
    onDefect: "offline",
  });
  const after = Deferred.makeUnsafe<Loaded<number, Fault>>();
  const unsubscribe = resource.subscribe(() => {
    const now = resource.current();
    if (now.status === "ready" && now.refreshFault === undefined)
      resource.refresh();
    else Deferred.doneUnsafe(after, Effect.succeed(now));
  });
  const state = await Effect.runPromise(Deferred.await(after));
  unsubscribe();
  return state;
};

describe("a followed read", () => {
  it("drops what it showed when the Node refuses a refresh, so a role that may no longer read sees none of it", async () => {
    expect(await afterOneRefresh("denied")).toStrictEqual({
      fault: "denied",
      status: "failed",
    });
    expect(await afterOneRefresh("unavailable")).toStrictEqual({
      fault: "unavailable",
      status: "failed",
    });
    expect(await afterOneRefresh("full")).toStrictEqual({
      fault: "full",
      status: "failed",
    });
  });

  it("keeps what it showed while the Node does not answer or is busy", async () => {
    expect(await afterOneRefresh("offline")).toStrictEqual({
      refreshFault: "offline",
      status: "ready",
      value: 1,
    });
    expect(await afterOneRefresh("busy")).toStrictEqual({
      refreshFault: "busy",
      status: "ready",
      value: 1,
    });
  });

  it("takes the screen's own `retried` over the default", async () => {
    expect(
      await afterOneRefresh("denied", { retried: () => true }),
    ).toStrictEqual({ refreshFault: "denied", status: "ready", value: 1 });
  });
});
