import { describe, expect, it } from "vitest";

import { goalDeliveryFor } from "./delivery.js";
import type { GoalRecord } from "./records.js";
import { absent } from "./testing/store-fixture.js";

const record = (revision: string, text?: string): GoalRecord => ({
  goal:
    text === undefined
      ? undefined
      : {
          budget: absent,
          digest: `sha256:${"a".repeat(64)}`,
          dod: [],
          revision,
          sessionId: "session_01",
          setAt: "2026-11-22T10:00:00.000Z",
          state: "active",
          text,
        },
  revision,
  sessionId: "session_01",
});

describe("goalDeliveryFor", () => {
  it("sends nothing for a Session that never had a goal", () => {
    expect(goalDeliveryFor()).toBeUndefined();
    expect(goalDeliveryFor(undefined, "1")).toBeUndefined();
  });

  it("leads with the active goal until its revision is delivered", () => {
    expect(goalDeliveryFor(record("1", "Ship it.\nTest it."))).toEqual({
      block: '<maia-goal revision="1">\nShip it.\nTest it.\n</maia-goal>',
      revision: "1",
    });
    expect(goalDeliveryFor(record("1", "Ship it."), "1")).toBeUndefined();
  });

  it("sends the new revision after a change", () => {
    expect(goalDeliveryFor(record("3", "Ship it, then docs."), "1")).toEqual({
      block: '<maia-goal revision="3">\nShip it, then docs.\n</maia-goal>',
      revision: "3",
    });
  });

  it("sends one cleared block for a cleared goal and then nothing", () => {
    expect(goalDeliveryFor(record("2"), "1")).toEqual({
      block: '<maia-goal revision="2" cleared="true"></maia-goal>',
      revision: "2",
    });
    expect(goalDeliveryFor(record("2"), "2")).toBeUndefined();
  });
});
