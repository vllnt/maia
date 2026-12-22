import { it } from "@effect/vitest";
import { Duration, Effect, Ref } from "effect";
import { describe, expect } from "vitest";

import { reconnecting } from "./client.js";
import { drainToIdle } from "./drain.js";
import { fakeNode, FAST } from "./testing/fake-node.js";

describe("draining a Node before an update", () => {
  it("splits more Projects than one hold takes and releases each hold", async () => {
    const node = fakeNode(130, [0]);
    await Effect.runPromise(drainToIdle(node.client, "n", FAST));
    expect(node.calls.filter((call) => call.startsWith("place"))).toEqual([
      "place:64",
      "place:64",
      "place:2",
    ]);
    expect(
      node.calls.filter((call) => call.startsWith("release")).sort(),
    ).toEqual(["release:hold_1", "release:hold_2", "release:hold_3"]);
  });

  it("releases a hold the Node committed when the drain is interrupted before the answer", async () => {
    const node = fakeNode(1, [0], { hangPlace: true });
    await Effect.runPromise(
      drainToIdle(node.client, "n", FAST).pipe(
        Effect.timeout(Duration.millis(50)),
        Effect.exit,
      ),
    );
    expect(node.calls).toContain("place:1");
    expect(node.held()).toEqual([]);
  });

  it("releases a hold whose answer was lost when the lookup also failed", async () => {
    const node = fakeNode(1, [0], { listFailures: 1, lostPlace: true });
    const error = await Effect.runPromise(
      Effect.flip(drainToIdle(node.client, "n", FAST)),
    );
    expect(error.message).toContain("did not confirm");
    expect(node.held()).toEqual([]);
  });

  it("releases the holds it placed when a later hold is refused", async () => {
    const node = fakeNode(70, [0], { refuseTargets: 6 });
    const error = await Effect.runPromise(
      Effect.flip(drainToIdle(node.client, "n", FAST)),
    );
    expect(error.message).toContain("did not confirm");
    // Its preview named the refused hold, so cleanup tries it too and nothing stays held.
    expect(node.calls.filter((call) => call.startsWith("release"))).toEqual([
      "release:hold_1",
      "release:hold_2",
    ]);
    expect(node.held()).toEqual([]);
    expect(node.calls.filter((call) => call === "place:6")).toHaveLength(3);
  });

  it("names the hold it could not release", async () => {
    const node = fakeNode(1, [0], { stuckRelease: true });
    const error = await Effect.runPromise(
      Effect.flip(drainToIdle(node.client, "n", FAST)),
    );
    expect(error.message).toContain("hold_1");
    expect(
      node.calls.filter((call) => call.startsWith("release")),
    ).toHaveLength(3);
  });

  it("finds a hold whose confirmation response was lost and releases it", async () => {
    const node = fakeNode(1, [0], {
      lostEveryResponse: false,
      lostFirstResponse: true,
    });
    await Effect.runPromise(drainToIdle(node.client, "n", FAST));
    expect(node.calls).toEqual([
      "busy:0",
      "place:1",
      "place:1",
      "busy:0",
      "release:hold_1",
      "release:hold_1",
    ]);
  });

  it("finds a committed hold when no response ever arrives, and still releases it", async () => {
    const node = fakeNode(1, [0], { lostEveryResponse: true });
    await Effect.runPromise(drainToIdle(node.client, "n", FAST));
    expect(node.calls.at(-1)).toBe("release:hold_1");
    expect(node.calls.filter((call) => call === "place:1")).toHaveLength(3);
  });

  it("repeats the exact confirmation on a retry", async () => {
    const node = fakeNode(1, [0], { lostFirstResponse: true });
    await Effect.runPromise(drainToIdle(node.client, "n", FAST));
    const places = node.confirmations.filter((entry) =>
      entry.includes('"targets"'),
    );
    expect(places).toHaveLength(2);
    expect(new Set(places).size).toBe(1);
    const releases = node.confirmations.filter((entry) =>
      entry.includes('"holdId"'),
    );
    expect(releases).toHaveLength(2);
    expect(new Set(releases).size).toBe(1);
  });

  it("strands a committed hold when the one connection drops", async () => {
    const node = fakeNode(1, [0], { dropConnection: true });
    const error = await Effect.runPromise(
      Effect.flip(drainToIdle(node.client, "n", FAST)),
    );
    // The dead connection cannot release it, and the failure names the hold.
    expect(error.message).toContain("hold_1");
    expect(error.message).toContain("still active");
  });

  it("reaches a committed hold again on a new connection and releases it", async () => {
    const node = fakeNode(1, [0], { dropConnection: true });
    await Effect.runPromise(drainToIdle(reconnecting(node.open), "n", FAST));
    expect(node.calls.at(-1)).toBe("release:hold_1");
  });
});

describe("restarting a Node that stays busy", () => {
  it("still fails the drain, and names the hold, when a hold cannot be released", async () => {
    const node = fakeNode(1, [0], { stuckRelease: true });
    const cut = await Effect.runPromise(Ref.make(0));
    const error = await Effect.runPromise(
      Effect.flip(
        drainToIdle(node.client, "n", { ...FAST, busyRestart: { cut } }),
      ),
    );
    expect(error.message).toContain("hold_1");
    expect(error.message).toContain("still active");
  });

  it("does not go ahead when a hold is refused, and releases what it placed", async () => {
    const node = fakeNode(70, [0], { refuseTargets: 6 });
    const cut = await Effect.runPromise(Ref.make(0));
    const error = await Effect.runPromise(
      Effect.flip(
        drainToIdle(node.client, "n", { ...FAST, busyRestart: { cut } }),
      ),
    );
    expect(error.message).toContain("did not confirm");
    expect(node.held()).toEqual([]);
  });
});
