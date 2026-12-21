import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  liveTerminalMutationOutcomeUnknownSchema,
  liveTerminalMutationReceiptSchema,
  liveTerminalReconcileParametersSchema,
  liveTerminalReconcileResultSchema,
  liveTerminalRestartResultSchema,
} from "../index.js";
import { MAX_TERMINAL_GENERATION } from "../session/index.js";
import {
  capability,
  createReceipt,
  policyReceiptBase,
  recordedAt,
  terminal,
} from "../testing/running-terminal.js";

describe("live terminal contract", () => {
  test("binds unknown and reconciliation to exact generation and operation", () => {
    const unknownWrite = {
      byteLength: 4,
      capability,
      commandId: "command_write_01",
      inputId: "input_01",
      inputSequence: 1,
      method: "terminal.input.write",
      mutationSequence: 2,
      nativeOperationSequence: 2,
      operation: "write",
      outcome: "outcome_unknown",
      reconciliation: "terminal.mutation.reconcile-required",
      replay: "forbidden",
      sha256:
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      terminalGeneration: 1,
      terminalId: terminal.id,
    } as const;
    assert.deepEqual(
      liveTerminalMutationOutcomeUnknownSchema.parse(unknownWrite),
      unknownWrite,
    );
    assert.equal(
      liveTerminalMutationOutcomeUnknownSchema.safeParse({
        ...unknownWrite,
        inputId: undefined,
      }).success,
      false,
    );
    assert.equal(
      liveTerminalMutationOutcomeUnknownSchema.safeParse({
        ...unknownWrite,
        method: "terminal.session.resize",
        operation: "resize",
      }).success,
      false,
    );
    assert.equal(
      liveTerminalReconcileResultSchema.safeParse({
        checkedAt: recordedAt,
        commandId: createReceipt.commandId,
        method: "terminal.mutation.reconcile",
        mutationSequence: 2,
        next: "new-mutation-only",
        operation: "create",
        originalReplay: "forbidden",
        receipt: createReceipt,
        state: "acknowledged",
        terminal,
        terminalGeneration: 1,
        terminalId: terminal.id,
      }).success,
      false,
    );
  });

  test("binds restart receipt, unknown phases, and reconciliation to source and target generations", () => {
    const targetRunning = {
      ...terminal,
      eventHead: "2",
      generation: 2,
      mutationHead: "2",
      revision: "3",
    } as const;
    const restartReceipt = {
      ...policyReceiptBase,
      commandId: "command_restart_01",
      method: "terminal.session.restart",
      mutationSequence: 2,
      nativeAcknowledgement: {
        fact: "generation_started",
        previousCleanup: "known_identity_members_complete",
      },
      operation: "restart",
      receiptId: "receipt_restart_01",
      sourceTerminalGeneration: 1,
      terminalGeneration: 2,
      terminalRevision: "3",
    } as const;
    assert.deepEqual(
      liveTerminalMutationReceiptSchema.parse(restartReceipt),
      restartReceipt,
    );
    assert.equal(
      liveTerminalRestartResultSchema.safeParse({
        method: "terminal.session.restart",
        outcome: "acknowledged",
        receipt: restartReceipt,
        terminal: targetRunning,
      }).success,
      true,
    );
    [
      { ...restartReceipt, sourceTerminalGeneration: undefined },
      { ...restartReceipt, sourceTerminalGeneration: 2 },
      { ...restartReceipt, sourceTerminalGeneration: 3 },
      {
        ...restartReceipt,
        sourceTerminalGeneration: MAX_TERMINAL_GENERATION,
        terminalGeneration: MAX_TERMINAL_GENERATION,
      },
    ].forEach((invalid) => {
      assert.equal(
        liveTerminalMutationReceiptSchema.safeParse(invalid).success,
        false,
      );
    });

    const sourceUnknownTerminal = {
      ...terminal,
      cleanup: {
        reason: "cleanup_deadline",
        semantic: "known_identity_members",
        state: "unknown",
      },
      revision: "3",
      state: "disconnected",
    } as const;
    const targetUnknownTerminal = {
      ...sourceUnknownTerminal,
      cleanup: {
        reason: "native_acknowledgement_lost",
        semantic: "known_identity_members",
        state: "unknown",
      },
      generation: 2,
    } as const;
    const sourceUnknown = {
      capability,
      commandId: restartReceipt.commandId,
      effectPhase: "source-cleanup",
      method: "terminal.session.restart",
      mutationSequence: 2,
      operation: "restart",
      outcome: "outcome_unknown",
      plannedTargetTerminalGeneration: 2,
      reconciliation: "terminal.mutation.reconcile-required",
      replay: "forbidden",
      sourceTerminalGeneration: 1,
      targetAttempt: "not-attempted",
      terminal: sourceUnknownTerminal,
      terminalId: terminal.id,
    } as const;
    const targetUnknown = {
      ...sourceUnknown,
      effectPhase: "target-start",
      targetAttempt: "may-have-been-attempted",
      terminal: targetUnknownTerminal,
    } as const;
    assert.deepEqual(
      liveTerminalMutationOutcomeUnknownSchema.parse(sourceUnknown),
      sourceUnknown,
    );
    assert.deepEqual(
      liveTerminalMutationOutcomeUnknownSchema.parse(targetUnknown),
      targetUnknown,
    );
    [
      { ...sourceUnknown, plannedTargetTerminalGeneration: 1 },
      { ...sourceUnknown, plannedTargetTerminalGeneration: 3 },
      { ...sourceUnknown, targetAttempt: "attempted" },
      { ...sourceUnknown, terminal: targetUnknownTerminal },
      { ...targetUnknown, terminal: sourceUnknownTerminal },
      { ...targetUnknown, targetAttempt: "not-attempted" },
      {
        ...targetUnknown,
        terminal: {
          ...targetUnknownTerminal,
          cleanup: {
            reason: "host_failed",
            semantic: "known_identity_members",
            state: "unknown",
          },
        },
      },
      {
        ...targetUnknown,
        plannedTargetTerminalGeneration: MAX_TERMINAL_GENERATION,
        sourceTerminalGeneration: MAX_TERMINAL_GENERATION,
      },
    ].forEach((invalid) => {
      assert.equal(
        liveTerminalMutationOutcomeUnknownSchema.safeParse(invalid).success,
        false,
      );
    });

    const reconcileParameters = {
      commandId: restartReceipt.commandId,
      mutationSequence: 2,
      operation: "restart",
      plannedTargetTerminalGeneration: 2,
      sourceTerminalGeneration: 1,
      terminalId: terminal.id,
    } as const;
    assert.deepEqual(
      liveTerminalReconcileParametersSchema.parse(reconcileParameters),
      reconcileParameters,
    );
    assert.equal(
      liveTerminalReconcileParametersSchema.safeParse({
        ...reconcileParameters,
        plannedTargetTerminalGeneration: 3,
      }).success,
      false,
    );

    const reconcileBase = {
      checkedAt: recordedAt,
      commandId: restartReceipt.commandId,
      method: "terminal.mutation.reconcile",
      mutationSequence: 2,
      operation: "restart",
      originalReplay: "forbidden",
      plannedTargetTerminalGeneration: 2,
      sourceTerminalGeneration: 1,
      terminalId: terminal.id,
    } as const;
    const sourceStillUnknown = {
      ...reconcileBase,
      effectPhase: "source-cleanup",
      next: "reconcile-again",
      receipt: "unknown",
      state: "still_unknown",
      targetAttempt: "not-attempted",
      terminal: sourceUnknownTerminal,
    } as const;
    const targetStillUnknown = {
      ...reconcileBase,
      effectPhase: "target-start",
      next: "reconcile-again",
      receipt: "unknown",
      state: "still_unknown",
      targetAttempt: "attempted",
      terminal: targetUnknownTerminal,
    } as const;
    const acknowledged = {
      ...reconcileBase,
      effectPhase: "target-start",
      next: "new-mutation-only",
      receipt: restartReceipt,
      state: "acknowledged",
      targetAttempt: "attempted",
      terminal: targetRunning,
    } as const;
    [sourceStillUnknown, targetStillUnknown, acknowledged].forEach((value) => {
      assert.deepEqual(liveTerminalReconcileResultSchema.parse(value), value);
    });
    [
      { ...sourceStillUnknown, terminal: targetUnknownTerminal },
      { ...targetStillUnknown, terminal: sourceUnknownTerminal },
      { ...acknowledged, commandId: "command_cross_wired" },
      {
        ...targetStillUnknown,
        terminal: {
          ...targetUnknownTerminal,
          cleanup: {
            reason: "node_restarted",
            semantic: "known_identity_members",
            state: "unknown",
          },
        },
      },
      {
        ...acknowledged,
        receipt: { ...restartReceipt, sourceTerminalGeneration: 2 },
      },
      { ...acknowledged, plannedTargetTerminalGeneration: 3 },
    ].forEach((invalid) => {
      assert.equal(
        liveTerminalReconcileResultSchema.safeParse(invalid).success,
        false,
      );
    });
  });
});
