import type { DatabaseSync } from "node:sqlite";

import type {
  LiveTerminalMutationReceipt,
  LiveTerminalSession,
} from "@maiaos/protocol";

import type { PersistedCommandResult } from "../../../../storage/journal/index.js";
import { LIVE_TERMINAL_EXECUTION_CAPABILITY } from "../../record/index.js";

import {
  digestJson,
  LOCAL_USER_ACTOR_ID,
  makeReceipt,
} from "./command-shared.js";

export type ControllerPolicyMethod =
  | "terminal.controller.acquire"
  | "terminal.controller.release"
  | "terminal.controller.request";

type ControllerPolicyIdentity =
  | {
      readonly method: "terminal.controller.acquire";
      readonly operation: "controller.acquire";
    }
  | {
      readonly method: "terminal.controller.release";
      readonly operation: "controller.release";
    }
  | {
      readonly method: "terminal.controller.request";
      readonly operation: "controller.request";
    };

type PolicyReceiptInput = {
  readonly commandId: string;
  readonly mutationSequence: number;
  readonly session: LiveTerminalSession;
} & ControllerPolicyIdentity;

const commonPolicyReceiptFields = (input: PolicyReceiptInput) => ({
  capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
  commandId: input.commandId,
  mutationSequence: input.mutationSequence,
  nativeAcknowledgement: { fact: "not_applicable" as const },
  terminalGeneration: input.session.generation,
  terminalId: input.session.id,
  terminalRevision: input.session.revision,
});

export const policyReceipt = (
  persisted: PersistedCommandResult,
  input: PolicyReceiptInput,
): LiveTerminalMutationReceipt => {
  const common = commonPolicyReceiptFields(input);
  switch (input.method) {
    case "terminal.controller.acquire":
      return makeReceipt(persisted, {
        ...common,
        method: input.method,
        operation: "controller.acquire",
      });
    case "terminal.controller.release":
      return makeReceipt(persisted, {
        ...common,
        method: input.method,
        operation: "controller.release",
      });
    case "terminal.controller.request":
      return makeReceipt(persisted, {
        ...common,
        method: input.method,
        operation: "controller.request",
      });
  }
};

const policyMutationSql = `INSERT INTO terminal_live_mutations(
  command_id, terminal_id, generation, mutation_sequence,
  native_operation_sequence, method, request_digest, effect_phase,
  controller_epoch, controller_revision,
  dispatch_state, acknowledgement_command_id, acknowledgement_kind,
  acknowledgement_digest, created_at, updated_at
) VALUES (?, ?, ?, ?, NULL, ?, ?, 'policy', ?, ?, 'acknowledged', ?,
  'policy-recorded', ?, ?, ?)`;

const nullValue: null = JSON.parse("null");

const policyMutationValues = (input: {
  readonly commandId: string;
  readonly controllerEpoch?: bigint;
  readonly controllerRevision?: bigint;
  readonly method: ControllerPolicyMethod;
  readonly mutationSequence: number;
  readonly receiptId: string;
  readonly recordedAt: string;
  readonly requestDigest: string;
  readonly session: LiveTerminalSession;
}) =>
  [
    input.commandId,
    input.session.id,
    input.session.generation,
    input.mutationSequence,
    input.method,
    input.requestDigest,
    input.controllerEpoch ?? nullValue,
    input.controllerRevision ?? nullValue,
    input.commandId,
    digestJson({ fact: "not_applicable", receiptId: input.receiptId }),
    input.recordedAt,
    input.recordedAt,
  ] as const;

export const insertPolicyMutation = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly controllerEpoch?: bigint;
    readonly controllerRevision?: bigint;
    readonly method: ControllerPolicyMethod;
    readonly mutationSequence: number;
    readonly receiptId: string;
    readonly recordedAt: string;
    readonly requestDigest: string;
    readonly session: LiveTerminalSession;
  },
): void => {
  database.prepare(policyMutationSql).run(...policyMutationValues(input));
};

export const duplicateReceipt = (
  receipt: LiveTerminalMutationReceipt,
): LiveTerminalMutationReceipt => ({ ...receipt, delivery: "duplicate" });

export const pseudoPersistedCommandResult = (input: {
  readonly method: ControllerPolicyMethod;
  readonly receiptId: string;
  readonly recordedAt: string;
  readonly terminalId: string;
}): PersistedCommandResult => ({
  actorId: LOCAL_USER_ACTOR_ID,
  aggregateRevision: "0",
  createdAt: input.recordedAt,
  duplicate: false,
  eventCursor: "0",
  method: input.method,
  receiptId: input.receiptId,
  resultJson: "{}",
  targetId: input.terminalId,
  targetType: "terminal",
});
