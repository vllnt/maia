import { describe, expect, it } from "vitest";
import { initialTransition, transition } from "xstate";

import {
  describeProcessHostLifecycle,
  type ProcessHostLifecycleEvent,
  processHostLifecycleMachine,
} from "./lifecycle.js";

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

  it("takes only the cleanup after a Terminal's incomplete output, leaving its close unacknowledged", () => {
    const beforeFailure = [
      { type: "launch" },
      { type: "prepared" },
      { type: "start" },
      { type: "started" },
      { type: "terminalControl" },
      { type: "terminalClose" },
      { type: "fail" },
    ] as const;
    const failed = runLifecycle(beforeFailure);
    expect(describeProcessHostLifecycle(failed.value)).toBe("failed");
    // The order the helper used to send: the close acknowledgement after the failure.
    expect(failed.can({ type: "terminalAck" })).toBe(false);
    const cleaned = runLifecycle([...beforeFailure, { type: "cleanup" }]);
    expect(describeProcessHostLifecycle(cleaned.value)).toBe("cleaned");
  });

  it("grants a lease once, between prepared and start", () => {
    expect(runLifecycle([{ type: "launch" }]).can({ type: "lease" })).toBe(
      false,
    );
    const leased = runLifecycle([
      { type: "launch" },
      { type: "prepared" },
      { type: "lease" },
    ]);
    expect(describeProcessHostLifecycle(leased.value)).toBe("leased");
    expect(leased.can({ type: "lease" })).toBe(false);
    expect(leased.can({ type: "terminate" })).toBe(true);
    const running = runLifecycle([
      { type: "launch" },
      { type: "prepared" },
      { type: "lease" },
      { type: "start" },
      { type: "started" },
    ]);
    expect(running.can({ type: "lease" })).toBe(false);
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
