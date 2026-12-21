import assert from "node:assert/strict";

import { describe, test } from "vitest";

import { terminalEventSchema, terminalSchema } from "../../index.js";
import { liveTerminalObserverCheckResultSchema } from "../index.js";
import {
  LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  MAX_TERMINAL_GENERATION,
} from "../session/index.js";
import {
  capability,
  recordedAt,
  terminal,
} from "../testing/running-terminal.js";

describe("live terminal contract", () => {
  test("delivers zero-output restart and disconnected lifecycle transitions", () => {
    const restartedTerminal = {
      ...terminal,
      eventHead: "2",
      generation: 2,
      revision: "2",
      updatedAt: recordedAt,
    } as const;
    const generationStarted = {
      capability,
      cursor: "2",
      previousCleanup: {
        semantic: "known_identity_members_complete",
        state: "known_identity_members_complete",
        unknownSurvivorExclusion: "unavailable",
      },
      previousGeneration: 1,
      previousRevision: "1",
      previousState: "restarting",
      recordedAt,
      schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
      terminal: restartedTerminal,
      terminalGeneration: 2,
      terminalId: terminal.id,
      transition: "generation-started",
      type: "lifecycle-transition",
    } as const;
    const restartCheck = liveTerminalObserverCheckResultSchema.parse({
      capability,
      events: [generationStarted],
      headCursor: "2",
      leaseExpiresAt: recordedAt,
      method: "terminal.observer.check",
      observerId: "attach_01",
      renewal: "successful-check-renewed",
      terminalGeneration: 2,
      terminalId: terminal.id,
      timedOut: false,
    });
    assert.equal(restartCheck.events[0]?.type, "lifecycle-transition");
    assert.equal(
      restartCheck.events.some((event) => event.type === "output"),
      false,
    );

    const disconnectedTerminal = {
      ...restartedTerminal,
      cleanup: {
        reason: "host_failed",
        semantic: "known_identity_members",
        state: "unknown",
      },
      eventHead: "3",
      revision: "3",
      state: "disconnected",
    } as const;
    const disconnected = {
      capability,
      cursor: "3",
      previousCleanup: restartedTerminal.cleanup,
      previousGeneration: 2,
      previousRevision: "2",
      previousState: "running",
      recordedAt,
      schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
      terminal: disconnectedTerminal,
      terminalGeneration: 2,
      terminalId: terminal.id,
      transition: "state-changed",
      type: "lifecycle-transition",
    } as const;
    const parsed = terminalEventSchema.parse(disconnected);
    assert.equal("type" in parsed && parsed.type, "lifecycle-transition");
    if ("type" in parsed && parsed.type === "lifecycle-transition") {
      assert.equal(parsed.terminal.state, "disconnected");
      assert.equal(parsed.terminal.cleanup.state, "unknown");
    }

    const impossibleSameState = {
      ...generationStarted,
      previousCleanup: terminal.cleanup,
      previousGeneration: 2,
      previousState: "running",
      terminal: restartedTerminal,
      transition: "state-changed",
    } as const;
    assert.equal(
      terminalEventSchema.safeParse(impossibleSameState).success,
      false,
    );

    const exitedTerminal = {
      ...terminal,
      cleanup: {
        semantic: "known_identity_members_complete",
        state: "known_identity_members_complete",
        unknownSurvivorExclusion: "unavailable",
      },
      eventHead: "2",
      exit: { code: 0, observedAt: recordedAt },
      revision: "2",
      state: "exited",
    } as const;
    const restartingPendingTerminal = {
      ...terminal,
      eventHead: "2",
      revision: "2",
      state: "restarting",
    } as const;
    const restartingCompleteTerminal = {
      ...restartingPendingTerminal,
      cleanup: exitedTerminal.cleanup,
    } as const;
    assert.equal(
      terminalSchema.safeParse(restartingPendingTerminal).success,
      true,
    );
    assert.equal(
      terminalSchema.safeParse(restartingCompleteTerminal).success,
      true,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        previousCleanup: terminal.cleanup,
        previousGeneration: 1,
        previousRevision: "1",
        previousState: "running",
        terminal: restartingPendingTerminal,
        terminalGeneration: 1,
        transition: "state-changed",
      }).success,
      true,
    );
    const exitedRestart = {
      ...generationStarted,
      previousGeneration: 1,
      previousRevision: "1",
      previousState: "exited",
      terminal: restartingCompleteTerminal,
      terminalGeneration: 1,
      transition: "state-changed",
    } as const;
    assert.equal(terminalEventSchema.safeParse(exitedRestart).success, true);
    assert.equal(
      terminalEventSchema.safeParse({
        ...exitedRestart,
        previousCleanup: terminal.cleanup,
        terminal: restartingPendingTerminal,
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...exitedRestart,
        previousCleanup: {
          reason: "host_failed",
          semantic: "known_identity_members",
          state: "unknown",
        },
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        previousCleanup: terminal.cleanup,
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        previousCleanup: terminal.cleanup,
        previousState: "creating",
        terminal: exitedTerminal,
        terminalGeneration: 1,
        transition: "state-changed",
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        terminal: { ...restartedTerminal, eventHead: "3" },
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        previousRevision: restartedTerminal.revision,
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        previousGeneration: MAX_TERMINAL_GENERATION,
        terminal: {
          ...restartedTerminal,
          generation: MAX_TERMINAL_GENERATION,
        },
        terminalGeneration: MAX_TERMINAL_GENERATION,
      }).success,
      false,
    );
  });

  test("admits create cleanup only through its explicit compensation transition", () => {
    const compensatedTerminal = {
      ...terminal,
      cleanup: {
        semantic: "known_identity_members_complete",
        state: "known_identity_members_complete",
        unknownSurvivorExclusion: "unavailable",
      },
      eventHead: "1",
      exit: { code: 7, observedAt: recordedAt },
      revision: "2",
      state: "exited",
    } as const;
    const event = {
      capability,
      cursor: "1",
      previousCleanup: terminal.cleanup,
      previousGeneration: 1,
      previousRevision: "1",
      previousState: "creating",
      recordedAt,
      schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
      terminal: compensatedTerminal,
      terminalGeneration: 1,
      terminalId: terminal.id,
      transition: "create-failure-cleanup",
      type: "lifecycle-transition",
    } as const;
    assert.deepEqual(terminalEventSchema.parse(event), event);
    [
      { ...event, transition: "state-changed" },
      { ...event, previousState: "running" },
      { ...event, previousRevision: "0" },
      {
        ...event,
        terminal: { ...compensatedTerminal, eventHead: "2" },
      },
      {
        ...event,
        terminal: { ...compensatedTerminal, cleanup: terminal.cleanup },
      },
    ].forEach((invalid) => {
      assert.equal(terminalEventSchema.safeParse(invalid).success, false);
    });
  });

  test("admits only the exact target-start unknown generation edge", () => {
    const previousCleanup = {
      semantic: "known_identity_members_complete",
      state: "known_identity_members_complete",
      unknownSurvivorExclusion: "unavailable",
    } as const;
    const targetUnknown = {
      ...terminal,
      cleanup: {
        reason: "native_acknowledgement_lost",
        semantic: "known_identity_members",
        state: "unknown",
      },
      eventHead: "3",
      generation: 2,
      revision: "3",
      state: "disconnected",
    } as const;
    const event = {
      capability,
      cursor: "3",
      previousCleanup,
      previousGeneration: 1,
      previousRevision: "2",
      previousState: "restarting",
      recordedAt,
      schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
      terminal: targetUnknown,
      terminalGeneration: 2,
      terminalId: terminal.id,
      transition: "generation-outcome-unknown",
      type: "lifecycle-transition",
    } as const;
    assert.deepEqual(terminalEventSchema.parse(event), event);
    [
      {
        ...event,
        terminal: { ...targetUnknown, generation: 1 },
        terminalGeneration: 1,
      },
      {
        ...event,
        terminal: { ...targetUnknown, generation: 3 },
        terminalGeneration: 3,
      },
      { ...event, previousCleanup: terminal.cleanup },
      { ...event, previousRevision: "1" },
      { ...event, previousState: "running" },
      {
        ...event,
        terminal: {
          ...targetUnknown,
          cleanup: {
            reason: "host_failed",
            semantic: "known_identity_members",
            state: "unknown",
          },
        },
      },
      {
        ...event,
        terminal: {
          ...targetUnknown,
          cleanup: terminal.cleanup,
          state: "running",
        },
      },
      {
        ...event,
        previousGeneration: MAX_TERMINAL_GENERATION,
        terminal: {
          ...targetUnknown,
          generation: MAX_TERMINAL_GENERATION,
        },
        terminalGeneration: MAX_TERMINAL_GENERATION,
      },
    ].forEach((invalid) => {
      assert.equal(terminalEventSchema.safeParse(invalid).success, false);
    });
  });
});
