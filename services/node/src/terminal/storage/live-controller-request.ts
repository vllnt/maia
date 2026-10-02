import type { DatabaseSync } from "node:sqlite";

import {
  type LiveTerminalControllerRequestParameters,
  type LiveTerminalControllerRequestResult,
  liveTerminalControllerRequestResultSchema,
  liveTerminalControllerRequestSchema,
  type LiveTerminalControllerRequestShowResult,
  type LiveTerminalSession,
  MAX_TERMINAL_MUTATION_SEQUENCE,
  TERMINAL_CONTROLLER_REQUEST_EXPIRY_MS,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors.js";
import {
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/journal.js";

import {
  commandForResult,
  LOCAL_USER_ACTOR_ID,
  newId,
  plusMilliseconds,
} from "./live-command-shared.js";
import {
  controllerRequestFromRow,
  readControllerRequest,
  readControllerRequestRow,
  reconcileLiveTerminalControllerPolicy,
} from "./live-controller-policy.js";
import {
  duplicateReceipt,
  insertPolicyMutation,
  policyReceipt,
  pseudoPersistedCommandResult,
} from "./live-controller-shared.js";
import {
  LIVE_TERMINAL_EXECUTION_CAPABILITY,
  readLiveTerminalSession,
} from "./live-record.js";
import { nextLiveTerminalBoundedSequence } from "./sqlite-counter.js";

type ControllerRequestCommandInput = {
  readonly parameters: LiveTerminalControllerRequestParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

type InsertControllerRequestContext = {
  readonly input: ControllerRequestCommandInput;
  readonly request: ReturnType<typeof makeControllerRequest>;
  readonly session: LiveTerminalSession;
};

const decodeRequestDuplicate = (
  database: DatabaseSync,
  input: ControllerRequestCommandInput,
  persisted: PersistedCommandResult,
): LiveTerminalControllerRequestResult => {
  const result = liveTerminalControllerRequestResultSchema.parse(
    JSON.parse(persisted.resultJson),
  );
  if (result.outcome !== "acknowledged") return result;
  const current = readControllerRequestRow(database, "command_id = ?", [
    input.parameters.commandId,
  ]);
  return {
    ...result,
    controllerRequest:
      current === undefined
        ? result.controllerRequest
        : controllerRequestFromRow(current),
    receipt: duplicateReceipt(result.receipt),
  };
};

const requireRequestableSession = (
  session: LiveTerminalSession,
  generation: number,
): void => {
  if (session.state === "running" && session.generation === generation) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The controller request generation is stale.",
    true,
  );
};

const countWaitingControllerRequests = (
  database: DatabaseSync,
  session: LiveTerminalSession,
): number =>
  (
    database
      .prepare(
        `SELECT COUNT(*) AS value FROM terminal_live_controller_requests
         WHERE terminal_id = ? AND generation = ?
           AND state IN ('pending', 'ready')`,
      )
      .get(session.id, session.generation) as { readonly value: number }
  ).value;

const makeControllerRequest = (
  database: DatabaseSync,
  input: ControllerRequestCommandInput,
  session: LiveTerminalSession,
) => {
  const expiresAt = plusMilliseconds(
    input.recordedAt,
    TERMINAL_CONTROLLER_REQUEST_EXPIRY_MS,
  );
  const activeLease = database
    .prepare(
      `SELECT 1 FROM terminal_live_controller_leases
       WHERE terminal_id = ? AND generation = ? AND state = 'active'`,
    )
    .get(session.id, session.generation);
  const waiting = countWaitingControllerRequests(database, session);
  return liveTerminalControllerRequestSchema.parse({
    capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
    expiresAt,
    id: newId("controller_request"),
    ...(activeLease === undefined && waiting === 0
      ? { state: "ready" }
      : { position: waiting + 1, state: "pending" }),
    requestedAt: input.recordedAt,
    terminalGeneration: session.generation,
    terminalId: session.id,
  });
};

const insertControllerRequest = (
  database: DatabaseSync,
  context: InsertControllerRequestContext,
): void => {
  const nullValue: null = JSON.parse("null");
  const { input, request, session } = context;
  database
    .prepare(
      `INSERT INTO terminal_live_controller_requests(
        controller_request_id, terminal_id, generation, command_id,
        state, position, requested_lease_ms, denial_reason, requested_at,
        expires_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    )
    .run(
      request.id,
      session.id,
      session.generation,
      input.parameters.commandId,
      request.state,
      request.state === "pending" ? request.position : nullValue,
      input.parameters.requestedLeaseDurationMs,
      input.recordedAt,
      request.expiresAt,
      input.recordedAt,
    );
};

const prepareControllerRequest = (
  database: DatabaseSync,
  input: ControllerRequestCommandInput,
) => {
  reconcileLiveTerminalControllerPolicy(database, {
    recordedAt: input.recordedAt,
    terminalGeneration: input.parameters.terminalGeneration,
    terminalId: input.parameters.terminalId,
  });
  const session = readLiveTerminalSession(
    database,
    input.parameters.terminalId,
  );
  requireRequestableSession(session, input.parameters.terminalGeneration);
  const controllerRequest = makeControllerRequest(database, input, session);
  const mutationSequence = nextLiveTerminalBoundedSequence(
    session.mutationHead,
    MAX_TERMINAL_MUTATION_SEQUENCE,
  );
  return {
    controllerRequest,
    mutationSequence,
    receiptId: newId("receipt"),
    session,
  };
};

type PreparedControllerRequest = ReturnType<typeof prepareControllerRequest>;

const makeControllerRequestResult = (
  input: ControllerRequestCommandInput,
  prepared: PreparedControllerRequest,
): LiveTerminalControllerRequestResult =>
  liveTerminalControllerRequestResultSchema.parse({
    controllerRequest: prepared.controllerRequest,
    method: "terminal.controller.request",
    outcome: "acknowledged",
    receipt: policyReceipt(
      pseudoPersistedCommandResult({
        method: "terminal.controller.request",
        receiptId: prepared.receiptId,
        recordedAt: input.recordedAt,
        terminalId: prepared.session.id,
      }),
      {
        commandId: input.parameters.commandId,
        method: "terminal.controller.request",
        mutationSequence: prepared.mutationSequence,
        operation: "controller.request",
        session: prepared.session,
      },
    ),
  });

const persistControllerRequest = (
  database: DatabaseSync,
  input: ControllerRequestCommandInput,
  prepared: PreparedControllerRequest,
): void => {
  insertPolicyMutation(database, {
    commandId: input.parameters.commandId,
    method: "terminal.controller.request",
    mutationSequence: prepared.mutationSequence,
    receiptId: prepared.receiptId,
    recordedAt: input.recordedAt,
    requestDigest: input.requestDigest,
    session: prepared.session,
  });
  insertControllerRequest(database, {
    input,
    request: prepared.controllerRequest,
    session: prepared.session,
  });
};

const commitPreparedControllerRequest = (
  database: DatabaseSync,
  context: {
    readonly input: ControllerRequestCommandInput;
    readonly prepared: PreparedControllerRequest;
    readonly result: LiveTerminalControllerRequestResult;
  },
): PersistedCommandResult => {
  const { input, prepared, result } = context;
  return commitCommandWithReceiptMutation({
    database,
    input: commandForResult({
      commandId: input.parameters.commandId,
      expectedRevision: BigInt(prepared.session.mutationHead),
      method: "terminal.controller.request",
      requestDigest: input.requestDigest,
      result,
      terminalId: prepared.session.id,
    }),
    mutateAfterReceipt: () => {
      persistControllerRequest(database, input, prepared);
    },
    receiptId: prepared.receiptId,
    recordedAt: input.recordedAt,
  });
};

export const requestLiveTerminalController = (
  database: DatabaseSync,
  input: ControllerRequestCommandInput,
): LiveTerminalControllerRequestResult => {
  const existing = findPersistedCommand(database, {
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: input.parameters.commandId,
    method: "terminal.controller.request",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined)
    return decodeRequestDuplicate(database, input, existing);
  const prepared = prepareControllerRequest(database, input);
  const result = makeControllerRequestResult(input, prepared);
  const persisted = commitPreparedControllerRequest(database, {
    input,
    prepared,
    result,
  });
  return persisted.duplicate
    ? requestLiveTerminalController(database, input)
    : result;
};

export const showLiveTerminalControllerRequest = (
  database: DatabaseSync,
  parameters: {
    readonly controllerRequestId: string;
    readonly terminalGeneration: number;
    readonly terminalId: string;
  },
  recordedAt?: string,
): LiveTerminalControllerRequestShowResult => {
  if (recordedAt !== undefined) {
    reconcileLiveTerminalControllerPolicy(database, {
      recordedAt,
      terminalGeneration: parameters.terminalGeneration,
      terminalId: parameters.terminalId,
    });
  }
  return {
    controllerRequest: readControllerRequest(database, parameters),
    method: "terminal.controller.request.show",
  };
};
