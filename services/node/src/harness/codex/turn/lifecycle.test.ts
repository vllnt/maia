import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import {
  codexTurnLifecycleMachine,
  describeCodexTurnLifecycle,
} from "./lifecycle.js";

describe("Codex turn lifecycle", () => {
  it("models dispatch, native start, and completion", () => {
    const actor = createActor(codexTurnLifecycleMachine).start();
    expect(describeCodexTurnLifecycle(actor.getSnapshot().value)).toBe(
      "queued",
    );
    actor.send({ type: "dispatch" });
    actor.send({ type: "start" });
    expect(describeCodexTurnLifecycle(actor.getSnapshot().value)).toBe(
      "running",
    );
    actor.send({ type: "complete" });
    expect(describeCodexTurnLifecycle(actor.getSnapshot().value)).toBe(
      "completed",
    );
    actor.stop();
  });

  it("keeps pre-acknowledgement failure distinct from an unknown outcome", () => {
    const failed = createActor(codexTurnLifecycleMachine).start();
    failed.send({ type: "dispatch" });
    failed.send({ type: "fail" });
    expect(describeCodexTurnLifecycle(failed.getSnapshot().value)).toBe(
      "failed",
    );
    failed.stop();

    const unknown = createActor(codexTurnLifecycleMachine).start();
    unknown.send({ type: "dispatch" });
    unknown.send({ type: "unknown" });
    expect(describeCodexTurnLifecycle(unknown.getSnapshot().value)).toBe(
      "outcome-unknown",
    );
    unknown.stop();
  });

  it("ignores invalid transitions and terminalizes native interruption", () => {
    const actor = createActor(codexTurnLifecycleMachine).start();
    actor.send({ type: "complete" });
    expect(describeCodexTurnLifecycle(actor.getSnapshot().value)).toBe(
      "queued",
    );
    actor.send({ type: "interrupt" });
    expect(describeCodexTurnLifecycle(actor.getSnapshot().value)).toBe(
      "queued",
    );
    actor.send({ type: "dispatch" });
    actor.send({ type: "interrupt" });
    expect(describeCodexTurnLifecycle(actor.getSnapshot().value)).toBe(
      "dispatching",
    );
    actor.send({ type: "start" });
    actor.send({ type: "interrupt" });
    expect(describeCodexTurnLifecycle(actor.getSnapshot().value)).toBe(
      "interrupted",
    );
    actor.send({ type: "complete" });
    expect(describeCodexTurnLifecycle(actor.getSnapshot().value)).toBe(
      "interrupted",
    );
    actor.stop();
  });

  it("keeps completed, failed, and unknown terminals closed to interrupt", () => {
    const completed = createActor(codexTurnLifecycleMachine).start();
    completed.send({ type: "dispatch" });
    completed.send({ type: "start" });
    completed.send({ type: "complete" });
    completed.send({ type: "interrupt" });
    expect(describeCodexTurnLifecycle(completed.getSnapshot().value)).toBe(
      "completed",
    );
    completed.stop();

    const failed = createActor(codexTurnLifecycleMachine).start();
    failed.send({ type: "dispatch" });
    failed.send({ type: "start" });
    failed.send({ type: "fail" });
    failed.send({ type: "interrupt" });
    expect(describeCodexTurnLifecycle(failed.getSnapshot().value)).toBe(
      "failed",
    );
    failed.stop();

    const unknown = createActor(codexTurnLifecycleMachine).start();
    unknown.send({ type: "dispatch" });
    unknown.send({ type: "start" });
    unknown.send({ type: "unknown" });
    unknown.send({ type: "interrupt" });
    expect(describeCodexTurnLifecycle(unknown.getSnapshot().value)).toBe(
      "outcome-unknown",
    );
    unknown.stop();
  });
});
