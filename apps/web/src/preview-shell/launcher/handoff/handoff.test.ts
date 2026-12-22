import { describe, expect, it } from "vitest";

import {
  BEFORE_CONNECTION,
  handoffAfter,
  type HandoffEvent,
  offerOf,
  type ShownLauncher,
} from "./handoff";

const TYPED: ShownLauncher = { mode: "all", query: "About" };

const after = (...events: readonly HandoffEvent[]) =>
  events.reduce(handoffAfter, BEFORE_CONNECTION);

const ON_LOCAL = after(
  { kind: "noted", shown: TYPED },
  { kind: "reached", node: "local" },
);

describe("the launcher a page hands to its first connection", () => {
  it("offers what was open before the page connected to the tree on this machine's Node, as it mounts and until something happens", () => {
    expect(offerOf(after({ kind: "noted", shown: TYPED }), "local")).toEqual(
      TYPED,
    );
    expect(offerOf(ON_LOCAL, "local")).toEqual(TYPED);
    expect(handoffAfter(ON_LOCAL, { kind: "reached", node: "local" })).toBe(
      ON_LOCAL,
    );
  });

  it("offers the step and query a person left last, the Project step included", () => {
    const step: ShownLauncher = { mode: "pick-project", query: "web" };
    const noted = after(
      { kind: "noted", shown: TYPED },
      { kind: "noted", shown: step },
    );
    expect(offerOf(noted, "local")).toEqual(step);
  });

  it("offers nothing once the launcher closed before the page connected", () => {
    const closed = after({ kind: "noted", shown: TYPED }, { kind: "noted" });
    expect(offerOf(closed, "local")).toBeUndefined();
  });

  it("offers nothing before the page connects, nor on a first Node other than this machine's, nor on this one after it", () => {
    const noted = after({ kind: "noted", shown: TYPED });
    expect(offerOf(noted)).toBeUndefined();
    expect(offerOf(noted, "other")).toBeUndefined();
    const elsewhere = handoffAfter(noted, { kind: "reached", node: "other" });
    expect(offerOf(elsewhere, "local")).toBeUndefined();
  });

  it.each([
    { event: { kind: "noted" }, name: "a close" },
    { event: { kind: "noted", shown: TYPED }, name: "a new note" },
    { event: { kind: "reached", node: "other" }, name: "another Node" },
  ] satisfies readonly { event: HandoffEvent; name: string }[])(
    "drops it on this machine's Node at $name, so a return offers nothing",
    ({ event }) => {
      const dropped = handoffAfter(ON_LOCAL, event);
      expect(offerOf(dropped, "local")).toBeUndefined();
      expect(handoffAfter(dropped, { kind: "noted", shown: TYPED })).toBe(
        dropped,
      );
    },
  );
});
