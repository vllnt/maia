import type { DatabaseSync } from "node:sqlite";

import type {
  RoutineTemplate,
  RoutineTrigger,
  RoutineTriggerCallOutcome,
} from "@maiaos/protocol";
import { Clock, Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";

import type { RoutineRequest, RoutineResult } from "./contract.js";
import {
  attachFireSession,
  claimDueFires,
  type ClaimedFire,
  type DueClaims,
  failStaleLaunches,
  type FinishedFireSession,
  finishedFireSessions,
  type FireSettlement,
  judgeClaimedFire,
  type Judgement,
  type PrecheckWorkspace,
  readPrecheckWorkspace,
  settleFire,
} from "./fires.js";
import {
  executeRoutineStoreRequest,
  fireExecutor,
  requireRoutineCreate,
  templateExecutor,
} from "./store.js";
import { findTrigger } from "./trigger.js";
import { type RecordedTriggerCall, recordTriggerCall } from "./trigger-call.js";

export type RoutineDatabaseOperations = {
  /** Records the Session a launching fire created, before that Session starts. */
  readonly attachRoutineFireSession: (input: {
    readonly fireId: string;
    readonly sessionId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  /** Runs the checks of a routine create and keeps nothing: no preview, no row. */
  readonly checkRoutineCreate: (
    input: Parameters<typeof requireRoutineCreate>[1],
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Claims the fires due now: each due cron routine moves to its next slot, each event routine reads the journal up to its head; one routine's failure leaves the rest claimed. */
  readonly claimDueRoutineFires: (
    limit: number,
  ) => Effect.Effect<DueClaims, NodeRuntimeError>;
  /** `precheckDigest` is the digest of a create's precheck script files, read before the request. */
  readonly executeRoutineRequest: (
    actorId: string,
    request: RoutineRequest,
    read?: { readonly precheckDigest?: string },
  ) => Effect.Effect<RoutineResult, NodeRuntimeError>;
  /** A launch cannot outlive its process: marks leftover launching fires unknown. */
  readonly failStaleRoutineLaunches: () => Effect.Effect<
    number,
    NodeRuntimeError
  >;
  /** The live Sessions of settled fires that nothing uses any more. */
  readonly finishedRoutineSessions: (
    limit: number,
  ) => Effect.Effect<readonly FinishedFireSession[], NodeRuntimeError>;
  /** The executor a fire of the template would launch: its Agent's harness, else as `templateExecutor` reads it. */
  readonly fireExecutor: (
    template: RoutineTemplate,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
  /** Judges a claimed fire again now, before each launch attempt. */
  readonly judgeRoutineFire: (
    fire: ClaimedFire,
  ) => Effect.Effect<Judgement, NodeRuntimeError>;
  /** The Workspace checkout a Project's routine precheck runs in. */
  readonly readPrecheckWorkspace: (
    projectId: string,
  ) => Effect.Effect<PrecheckWorkspace, NodeRuntimeError>;
  /** The trigger a signed call names, or nothing; the ingress reads it before it checks the signature. */
  readonly readRoutineTrigger: (
    triggerId: string,
  ) => Effect.Effect<RoutineTrigger | undefined, NodeRuntimeError>;
  /** Records one authenticated call and its fire in one transaction, or refuses and writes nothing. */
  readonly recordRoutineTriggerCall: (
    call: RecordedTriggerCall,
  ) => Effect.Effect<RoutineTriggerCallOutcome, NodeRuntimeError>;
  readonly settleRoutineFire: (
    fireId: string,
    settlement: FireSettlement,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** The executor a template's Connection would run, or nothing when the template names no live Connection. */
  readonly templateExecutor: (
    template: RoutineTemplate,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
};

/** The checks of a routine create, at the Node's clock, with no preview kept. */
const checkCreate =
  (database: DatabaseSync): RoutineDatabaseOperations["checkRoutineCreate"] =>
  (input) =>
    Effect.flatMap(Clock.currentTimeMillis, (millis) =>
      wrapStoreRead(() => {
        requireRoutineCreate(
          { database, now: new Date(millis).toISOString() },
          input,
        );
      }),
    );

const readOperations = (
  database: DatabaseSync,
): Pick<
  RoutineDatabaseOperations,
  | "checkRoutineCreate"
  | "finishedRoutineSessions"
  | "fireExecutor"
  | "judgeRoutineFire"
  | "readPrecheckWorkspace"
  | "readRoutineTrigger"
  | "templateExecutor"
> => ({
  checkRoutineCreate: checkCreate(database),
  finishedRoutineSessions: (limit) =>
    wrapStoreRead(() => finishedFireSessions(database, limit)),
  fireExecutor: (template) =>
    wrapStoreRead(() => fireExecutor(database, template)),
  judgeRoutineFire: (fire) =>
    wrapStoreRead(() => judgeClaimedFire(database, fire)),
  readPrecheckWorkspace: (projectId) =>
    wrapStoreRead(() => readPrecheckWorkspace(database, projectId)),
  readRoutineTrigger: (triggerId) =>
    wrapStoreRead(() => findTrigger(database, triggerId)),
  templateExecutor: (template) =>
    wrapStoreRead(() => templateExecutor(database, template)),
});

/** Routine writes share the Node's single writer, so the next claim reads each committed pause. */
export const makeRoutineDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): RoutineDatabaseOperations => ({
  attachRoutineFireSession: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      attachFireSession(database, input, now);
    }),
  claimDueRoutineFires: (limit) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      claimDueFires(database, now, limit),
    ),
  executeRoutineRequest: (actorId, request, read) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      executeRoutineStoreRequest({ actorId, database, now, ...read }, request),
    ),
  failStaleRoutineLaunches: () =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      failStaleLaunches(database, now),
    ),
  ...readOperations(database),
  recordRoutineTriggerCall: (call) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      recordTriggerCall({ database, now }, call),
    ),
  settleRoutineFire: (fireId, settlement) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      settleFire(database, { fireId, now, settlement });
    }),
});
