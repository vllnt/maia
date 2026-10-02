import type { DatabaseSync } from "node:sqlite";

import {
  type LiveTerminalControllerAcquireParameters,
  type LiveTerminalControllerAcquireResult,
  liveTerminalControllerAcquireResultSchema,
  liveTerminalControllerLeaseSchema,
  type LiveTerminalControllerReleaseParameters,
  type LiveTerminalControllerReleaseResult,
  liveTerminalControllerReleaseResultSchema,
  type LiveTerminalSession,
  MAX_TERMINAL_CONTROLLER_LEASE_MS,
  MAX_TERMINAL_MUTATION_SEQUENCE,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors.js";
import {
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/journal.js";
import {
  transitionControllerLease,
  transitionControllerRequest,
} from "../live-lifecycle.js";

import {
  commandForResult,
  LOCAL_USER_ACTOR_ID,
  newId,
  plusMilliseconds,
} from "./live-command-shared.js";
import {
  normalizePendingPositions,
  readControllerRequestRowByIdentity,
  reconcileControllerPolicyInTransaction,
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
import {
  advanceLiveTerminalSqliteInteger,
  nextLiveTerminalBoundedSequence,
} from "./sqlite-counter.js";

const nextControllerEpoch = (
  database: DatabaseSync,
  terminalId: string,
): string => {
  const row = database
    .prepare(
      `SELECT CAST(COALESCE(MAX(epoch), 0) AS TEXT) AS value
       FROM terminal_live_controller_leases WHERE terminal_id = ?`,
    )
    .get(terminalId) as { readonly value: string };
  return advanceLiveTerminalSqliteInteger(row.value).toString();
};

const decodeAcquireDuplicate = (
  persisted: PersistedCommandResult,
): LiveTerminalControllerAcquireResult => {
  const result = liveTerminalControllerAcquireResultSchema.parse(
    JSON.parse(persisted.resultJson),
  );
  return result.outcome === "acknowledged"
    ? { ...result, receipt: duplicateReceipt(result.receipt) }
    : result;
};

type AcquireCommandInput = {
  readonly parameters: LiveTerminalControllerAcquireParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const requireAcquirableSession = (
  session: LiveTerminalSession,
  parameters: LiveTerminalControllerAcquireParameters,
): void => {
  if (
    session.state === "running" &&
    session.generation === parameters.terminalGeneration &&
    session.revision === parameters.expectedTerminalRevision
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The controller acquisition fence is stale.",
    true,
  );
};

const requireReadyControllerRequest = (
  request: ReturnType<typeof readControllerRequestRowByIdentity>,
  recordedAt: string,
): void => {
  transitionControllerRequest(request.state, { type: "acquire" });
  if (request.state === "ready" && request.expiresAt > recordedAt) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The controller request is not ready.",
    true,
  );
};

const readAcquirableControllerAuthority = (
  database: DatabaseSync,
  input: AcquireCommandInput,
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
  requireAcquirableSession(session, input.parameters);
  const request = readControllerRequestRowByIdentity(
    database,
    input.parameters,
  );
  requireReadyControllerRequest(request, input.recordedAt);
  return { request, session };
};

type AcquireAuthority = ReturnType<typeof readAcquirableControllerAuthority>;

const makeControllerLease = (
  database: DatabaseSync,
  input: AcquireCommandInput,
  authority: AcquireAuthority,
) =>
  liveTerminalControllerLeaseSchema.parse({
    capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
    epoch: nextControllerEpoch(database, authority.session.id),
    expiresAt: plusMilliseconds(
      input.recordedAt,
      Math.min(
        MAX_TERMINAL_CONTROLLER_LEASE_MS,
        authority.request.requestedLeaseMs,
      ),
    ),
    id: newId("controller_lease"),
    revision: "1",
    state: "active",
    terminalGeneration: authority.session.generation,
    terminalId: authority.session.id,
  });

const prepareAcquireMutation = (
  database: DatabaseSync,
  input: AcquireCommandInput,
  authority: AcquireAuthority,
) => {
  const { session } = authority;
  const mutationSequence = nextLiveTerminalBoundedSequence(
    session.mutationHead,
    MAX_TERMINAL_MUTATION_SEQUENCE,
  );
  const sessionRevision = advanceLiveTerminalSqliteInteger(session.revision);
  const updatedSession = {
    ...session,
    mutationHead: String(mutationSequence),
    revision: String(sessionRevision),
    updatedAt: input.recordedAt,
  } satisfies LiveTerminalSession;
  return {
    ...authority,
    lease: makeControllerLease(database, input, authority),
    mutationSequence,
    receiptId: newId("receipt"),
    sessionRevision,
    updatedSession,
  };
};

type PreparedAcquire = ReturnType<typeof prepareAcquireMutation>;

const makeAcquireResult = (
  input: AcquireCommandInput,
  prepared: PreparedAcquire,
): LiveTerminalControllerAcquireResult =>
  liveTerminalControllerAcquireResultSchema.parse({
    lease: prepared.lease,
    method: "terminal.controller.acquire",
    outcome: "acknowledged",
    receipt: policyReceipt(
      pseudoPersistedCommandResult({
        method: "terminal.controller.acquire",
        receiptId: prepared.receiptId,
        recordedAt: input.recordedAt,
        terminalId: prepared.session.id,
      }),
      {
        commandId: input.parameters.commandId,
        method: "terminal.controller.acquire",
        mutationSequence: prepared.mutationSequence,
        operation: "controller.acquire",
        session: prepared.updatedSession,
      },
    ),
  });

const insertControllerLease = (
  database: DatabaseSync,
  input: AcquireCommandInput,
  prepared: PreparedAcquire,
): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_controller_leases(
        lease_id, terminal_id, generation, epoch, revision, state,
        expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 1, 'active', ?, ?, ?)`,
    )
    .run(
      prepared.lease.id,
      prepared.session.id,
      prepared.session.generation,
      BigInt(prepared.lease.epoch),
      prepared.lease.expiresAt,
      input.recordedAt,
      input.recordedAt,
    );
};

const persistAcquireMutation = (
  database: DatabaseSync,
  input: AcquireCommandInput,
  prepared: PreparedAcquire,
): void => {
  insertPolicyMutation(database, {
    commandId: input.parameters.commandId,
    method: "terminal.controller.acquire",
    mutationSequence: prepared.mutationSequence,
    receiptId: prepared.receiptId,
    recordedAt: input.recordedAt,
    requestDigest: input.requestDigest,
    session: prepared.session,
  });
  updateAcquiredControllerAuthority(database, input, prepared);
};

const updateAcquiredControllerAuthority = (
  database: DatabaseSync,
  input: AcquireCommandInput,
  prepared: PreparedAcquire,
): void => {
  database
    .prepare(
      `DELETE FROM terminal_live_controller_requests
       WHERE controller_request_id = ?`,
    )
    .run(prepared.request.id);
  insertControllerLease(database, input, prepared);
  database
    .prepare(
      `UPDATE terminal_live_sessions SET revision = ?,
        updated_at = ? WHERE terminal_id = ?`,
    )
    .run(prepared.sessionRevision, input.recordedAt, prepared.session.id);
  normalizePendingPositions(database, {
    generation: prepared.session.generation,
    recordedAt: input.recordedAt,
    terminalId: prepared.session.id,
  });
};

const commitAcquireMutation = (
  database: DatabaseSync,
  context: {
    readonly input: AcquireCommandInput;
    readonly prepared: PreparedAcquire;
    readonly result: LiveTerminalControllerAcquireResult;
  },
): PersistedCommandResult => {
  const { input, prepared, result } = context;
  return commitCommandWithReceiptMutation({
    database,
    input: commandForResult({
      commandId: input.parameters.commandId,
      expectedRevision: BigInt(prepared.session.mutationHead),
      method: "terminal.controller.acquire",
      requestDigest: input.requestDigest,
      result,
      terminalId: prepared.session.id,
    }),
    mutateAfterReceipt: () => {
      persistAcquireMutation(database, input, prepared);
    },
    receiptId: prepared.receiptId,
    recordedAt: input.recordedAt,
  });
};

export const acquireLiveTerminalController = (
  database: DatabaseSync,
  input: AcquireCommandInput,
): LiveTerminalControllerAcquireResult => {
  const existing = findPersistedCommand(database, {
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: input.parameters.commandId,
    method: "terminal.controller.acquire",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) return decodeAcquireDuplicate(existing);
  const authority = readAcquirableControllerAuthority(database, input);
  const prepared = prepareAcquireMutation(database, input, authority);
  const result = makeAcquireResult(input, prepared);
  const persisted = commitAcquireMutation(database, {
    input,
    prepared,
    result,
  });
  return persisted.duplicate ? decodeAcquireDuplicate(persisted) : result;
};

const readActiveLease = (
  database: DatabaseSync,
  controller: LiveTerminalControllerReleaseParameters["controller"],
):
  | undefined
  | {
      readonly epoch: string;
      readonly expiresAt: string;
      readonly revision: string;
      readonly state: string;
    } =>
  database
    .prepare(
      `SELECT CAST(epoch AS TEXT) AS epoch,
        CAST(revision AS TEXT) AS revision, state, expires_at AS expiresAt
       FROM terminal_live_controller_leases WHERE lease_id = ?
         AND terminal_id = ? AND generation = ?`,
    )
    .get(
      controller.id,
      controller.terminalId,
      controller.terminalGeneration,
    ) as
    | undefined
    | {
        readonly epoch: string;
        readonly expiresAt: string;
        readonly revision: string;
        readonly state: string;
      };

const requireActiveLease = (
  database: DatabaseSync,
  controller: LiveTerminalControllerReleaseParameters["controller"],
  recordedAt: string,
): void => {
  const row = readActiveLease(database, controller);
  if (
    row?.state !== "active" ||
    row.epoch !== controller.epoch ||
    row.revision !== controller.revision ||
    row.expiresAt !== controller.expiresAt ||
    row.expiresAt <= recordedAt
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Terminal controller fence is stale.",
      true,
    );
  }
};

export const assertLiveTerminalControllerLease = requireActiveLease;

const decodeReleaseDuplicate = (
  persisted: PersistedCommandResult,
): LiveTerminalControllerReleaseResult => {
  const result = liveTerminalControllerReleaseResultSchema.parse(
    JSON.parse(persisted.resultJson),
  );
  return result.outcome === "acknowledged"
    ? { ...result, receipt: duplicateReceipt(result.receipt) }
    : result;
};

type ReleaseCommandInput = {
  readonly parameters: LiveTerminalControllerReleaseParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const readReleasableControllerAuthority = (
  database: DatabaseSync,
  input: ReleaseCommandInput,
): LiveTerminalSession => {
  reconcileLiveTerminalControllerPolicy(database, {
    recordedAt: input.recordedAt,
    terminalGeneration: input.parameters.controller.terminalGeneration,
    terminalId: input.parameters.terminalId,
  });
  const session = readLiveTerminalSession(
    database,
    input.parameters.terminalId,
  );
  if (session.revision !== input.parameters.expectedTerminalRevision) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The controller release fence is stale.",
      true,
    );
  }
  requireActiveLease(database, input.parameters.controller, input.recordedAt);
  transitionControllerLease("active", { type: "release" });
  return session;
};

const makeReleasedControllerLease = (
  input: ReleaseCommandInput,
  leaseRevision: bigint,
) =>
  liveTerminalControllerLeaseSchema.parse({
    ...input.parameters.controller,
    capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
    revision: String(leaseRevision),
    state: "released",
  });

const prepareReleaseMutation = (
  input: ReleaseCommandInput,
  session: LiveTerminalSession,
) => {
  const mutationSequence = nextLiveTerminalBoundedSequence(
    session.mutationHead,
    MAX_TERMINAL_MUTATION_SEQUENCE,
  );
  const leaseRevision = advanceLiveTerminalSqliteInteger(
    input.parameters.controller.revision,
  );
  const sessionRevision = advanceLiveTerminalSqliteInteger(session.revision);
  const updatedSession = {
    ...session,
    mutationHead: String(mutationSequence),
    revision: String(sessionRevision),
    updatedAt: input.recordedAt,
  } satisfies LiveTerminalSession;
  return {
    leaseRevision,
    mutationSequence,
    receiptId: newId("receipt"),
    released: makeReleasedControllerLease(input, leaseRevision),
    session,
    sessionRevision,
    updatedSession,
  };
};

type PreparedRelease = ReturnType<typeof prepareReleaseMutation>;

const makeReleaseResult = (
  input: ReleaseCommandInput,
  prepared: PreparedRelease,
): LiveTerminalControllerReleaseResult =>
  liveTerminalControllerReleaseResultSchema.parse({
    lease: prepared.released,
    method: "terminal.controller.release",
    outcome: "acknowledged",
    receipt: policyReceipt(
      pseudoPersistedCommandResult({
        method: "terminal.controller.release",
        receiptId: prepared.receiptId,
        recordedAt: input.recordedAt,
        terminalId: prepared.session.id,
      }),
      {
        commandId: input.parameters.commandId,
        method: "terminal.controller.release",
        mutationSequence: prepared.mutationSequence,
        operation: "controller.release",
        session: prepared.updatedSession,
      },
    ),
  });

const persistReleaseMutation = (
  database: DatabaseSync,
  input: ReleaseCommandInput,
  prepared: PreparedRelease,
): void => {
  insertPolicyMutation(database, {
    commandId: input.parameters.commandId,
    controllerEpoch: BigInt(input.parameters.controller.epoch),
    controllerRevision: BigInt(input.parameters.controller.revision),
    method: "terminal.controller.release",
    mutationSequence: prepared.mutationSequence,
    receiptId: prepared.receiptId,
    recordedAt: input.recordedAt,
    requestDigest: input.requestDigest,
    session: prepared.session,
  });
  updateReleasedControllerAuthority(database, input, prepared);
};

const updateReleasedControllerAuthority = (
  database: DatabaseSync,
  input: ReleaseCommandInput,
  prepared: PreparedRelease,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_controller_leases
       SET state = 'released', revision = ?, updated_at = ?
       WHERE lease_id = ? AND state = 'active'`,
    )
    .run(prepared.leaseRevision, input.recordedAt, prepared.released.id);
  database
    .prepare(
      `UPDATE terminal_live_sessions SET revision = ?,
        updated_at = ? WHERE terminal_id = ?`,
    )
    .run(prepared.sessionRevision, input.recordedAt, prepared.session.id);
  reconcileControllerPolicyInTransaction(database, {
    recordedAt: input.recordedAt,
    terminalGeneration: prepared.session.generation,
    terminalId: prepared.session.id,
  });
};

const commitReleaseMutation = (
  database: DatabaseSync,
  context: {
    readonly input: ReleaseCommandInput;
    readonly prepared: PreparedRelease;
    readonly result: LiveTerminalControllerReleaseResult;
  },
): PersistedCommandResult => {
  const { input, prepared, result } = context;
  return commitCommandWithReceiptMutation({
    database,
    input: commandForResult({
      commandId: input.parameters.commandId,
      expectedRevision: BigInt(prepared.session.mutationHead),
      method: "terminal.controller.release",
      requestDigest: input.requestDigest,
      result,
      terminalId: prepared.session.id,
    }),
    mutateAfterReceipt: () => {
      persistReleaseMutation(database, input, prepared);
    },
    receiptId: prepared.receiptId,
    recordedAt: input.recordedAt,
  });
};

export const releaseLiveTerminalController = (
  database: DatabaseSync,
  input: ReleaseCommandInput,
): LiveTerminalControllerReleaseResult => {
  const existing = findPersistedCommand(database, {
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: input.parameters.commandId,
    method: "terminal.controller.release",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) return decodeReleaseDuplicate(existing);
  const session = readReleasableControllerAuthority(database, input);
  const prepared = prepareReleaseMutation(input, session);
  const result = makeReleaseResult(input, prepared);
  const persisted = commitReleaseMutation(database, {
    input,
    prepared,
    result,
  });
  return persisted.duplicate ? decodeReleaseDuplicate(persisted) : result;
};

export { type LiveTerminalControllerLease } from "@maiaos/protocol";
