import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import {
  codexSessionLifecycleMachine,
  describeCodexSessionLifecycle,
} from "./session-lifecycle.js";

describe("Codex session lifecycle", () => {
  it("models queued activation, readiness, and scoped stop", () => {
    const actor = createActor(codexSessionLifecycleMachine).start();
    expect(describeCodexSessionLifecycle(actor.getSnapshot().value)).toBe(
      "queued",
    );
    actor.send({ type: "claim" });
    expect(describeCodexSessionLifecycle(actor.getSnapshot().value)).toBe(
      "launching",
    );
    actor.send({ type: "ready" });
    actor.send({ type: "stop" });
    actor.send({ type: "stopped" });
    expect(describeCodexSessionLifecycle(actor.getSnapshot().value)).toBe(
      "stopped",
    );
    actor.stop();
  });

  it("ignores invalid transitions and exposes terminal failure", () => {
    const actor = createActor(codexSessionLifecycleMachine).start();
    actor.send({ type: "ready" });
    expect(describeCodexSessionLifecycle(actor.getSnapshot().value)).toBe(
      "queued",
    );
    actor.send({ type: "fail" });
    expect(describeCodexSessionLifecycle(actor.getSnapshot().value)).toBe(
      "failed",
    );
    actor.stop();
  });

  it("separates durable recovery from first activation", () => {
    const actor = createActor(codexSessionLifecycleMachine).start();
    actor.send({ type: "recover" });
    expect(describeCodexSessionLifecycle(actor.getSnapshot().value)).toBe(
      "recovering",
    );
    actor.send({ type: "ready" });
    expect(describeCodexSessionLifecycle(actor.getSnapshot().value)).toBe(
      "ready",
    );
    actor.stop();
  });
});
