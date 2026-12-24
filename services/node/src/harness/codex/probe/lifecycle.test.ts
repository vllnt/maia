import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import {
  codexProbeLifecycleMachine,
  describeCodexProbeLifecycle,
} from "./lifecycle.js";

describe("Codex probe lifecycle", () => {
  it("models handshake, readiness, and stop", () => {
    const actor = createActor(codexProbeLifecycleMachine).start();

    expect(describeCodexProbeLifecycle(actor.getSnapshot().value)).toBe(
      "stopped",
    );
    actor.send({ type: "start" });
    expect(describeCodexProbeLifecycle(actor.getSnapshot().value)).toBe(
      "starting",
    );
    actor.send({ type: "handshakeStart" });
    expect(describeCodexProbeLifecycle(actor.getSnapshot().value)).toBe(
      "handshaking",
    );
    actor.send({ type: "handshakeReady" });
    expect(describeCodexProbeLifecycle(actor.getSnapshot().value)).toBe(
      "ready",
    );
    actor.send({ type: "stop" });
    actor.send({ type: "stopped" });
    expect(describeCodexProbeLifecycle(actor.getSnapshot().value)).toBe(
      "stopped",
    );
    actor.stop();
  });

  it("has a terminal failure state", () => {
    const actor = createActor(codexProbeLifecycleMachine).start();
    actor.send({ type: "start" });
    actor.send({ type: "fail" });
    expect(describeCodexProbeLifecycle(actor.getSnapshot().value)).toBe(
      "failed",
    );
    expect(actor.getSnapshot().status).toBe("done");
  });
});
