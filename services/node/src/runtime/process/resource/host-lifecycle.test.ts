import { describe, expect, it } from "vitest";
import { initialTransition, transition } from "xstate";

import {
  describeProcessHostLifecycle,
  type ProcessHostLifecycleEvent,
  processHostLifecycleMachine,
} from "./host-lifecycle.js";

const runLifecycle = (events: readonly ProcessHostLifecycleEvent[]) => {
  let [snapshot] = initialTransition(processHostLifecycleMachine);
  events.forEach((event) => {
    expect(
      snapshot.can(event),
      `${describeProcessHostLifecycle(snapshot.value)} -> ${event.type}`,
    ).toBe(true);
    [snapshot] = transition(processHostLifecycleMachine, snapshot, event);
  });
  return snapshot;
};

describe("process-host XState lifecycle", () => {
  it("owns the complete prepared, running, terminating, and cleanup order", () => {
    const snapshot = runLifecycle([
      { type: "launch" },
      { type: "prepared" },
      { type: "start" },
      { type: "started" },
      { type: "stdinData" },
      { type: "stdinClose" },
      { type: "output" },
      { type: "snapshot" },
      { type: "terminate" },
      { type: "output" },
      { type: "snapshot" },
      { type: "exit" },
      { type: "cleanup" },
    ]);
    expect(describeProcessHostLifecycle(snapshot.value)).toBe("cleaned");
    expect(snapshot.status).toBe("done");
  });

  it("rejects input after close and duplicate lifecycle events", () => {
    const running = runLifecycle([
      { type: "launch" },
      { type: "prepared" },
      { type: "start" },
      { type: "started" },
      { type: "stdinClose" },
    ]);
    expect(describeProcessHostLifecycle(running.value)).toBe("running");
    expect(running.can({ type: "stdinData" })).toBe(false);
    expect(running.can({ type: "start" })).toBe(false);
    expect(running.can({ type: "stdinClose" })).toBe(false);
  });

  it("keeps host failure distinct from target exit until cleanup", () => {
    const failed = runLifecycle([{ type: "launch" }, { type: "fail" }]);
    expect(describeProcessHostLifecycle(failed.value)).toBe("failed");
    expect(failed.can({ type: "exit" })).toBe(false);
    expect(failed.can({ type: "cleanup" })).toBe(true);
  });

  it("does not admit product start before the stopped target receipt", () => {
    const [initial] = initialTransition(processHostLifecycleMachine);
    expect(initial.can({ type: "start" })).toBe(false);
    const [launchSent] = transition(processHostLifecycleMachine, initial, {
      type: "launch",
    });
    expect(launchSent.can({ type: "start" })).toBe(false);
    expect(launchSent.can({ type: "prepared" })).toBe(true);
  });
});
