import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { ReceiptListParameters } from "@maiaos/protocol";
import { Context, DateTime, Effect, Layer, Option, Semaphore } from "effect";

import { makeAgentPermissionDatabaseOperations } from "../../agent/index.js";
import { makeAgentsDatabaseOperations } from "../../agents/index.js";
import { makeApprovalService } from "../../approval/index.js";
import { type BoardStore, makeBoardStore } from "../../board/index.js";
import {
  type BrowserServiceInput,
  makeBrowserService,
} from "../../browser/index.js";
import {
  listPersistedReceipts,
  receiptNotFound,
  receiptResultFromCommand,
} from "../../command-receipt/storage/index.js";
import {
  connectionAccountsDirectory,
  makeConnectionDatabaseOperations,
} from "../../connection/index.js";
import {
  type DiscoveryDatabaseOperations,
  makeDiscoveryDatabaseOperations,
} from "../../discovery/index.js";
import { makeDriftDatabaseOperations } from "../../drift/index.js";
import { makeEditorDatabaseOperations } from "../../editor/index.js";
import {
  guardJournal,
  listObservationRecords,
  makeCursorKeyLoader,
  makeJournalReader,
  readEventJournalSnapshot,
} from "../../events/index.js";
import {
  makeExecutionDatabaseOperations,
  makePlacementDatabaseOperations,
} from "../../execution/storage/index.js";
import {
  makeGithubDatabaseOperations,
  requirePullRequestTarget,
} from "../../github/index.js";
import { makeGoalDatabaseOperations } from "../../goal/index.js";
import { recoverPiRpcAuthorizationStorage } from "../../harness/pi-rpc/authorization/index.js";
import {
  type HoldDatabaseOperations,
  makeHoldDatabaseOperations,
} from "../../hold/index.js";
import { deniedProposalDecision, makeInboxService } from "../../inbox/index.js";
import {
  ensureInteractionCursorSecret,
  keepMetadataCursorSecret,
  makeInteractionDatabaseOperations,
} from "../../interaction/index.js";
import { makeMcpServersDatabaseOperations } from "../../mcp-servers/index.js";
import { makeNodeUpdateDatabaseOperations } from "../../node-update/index.js";
import {
  acknowledgeOrchestrationDelivery,
  cancelOrchestrationQuestion,
  checkOrchestrationInbox,
  createOrchestrationRun,
  listOrchestrationRuns,
  listOrchestrationTasks,
  openOrchestrationQuestion,
  replyOrchestrationQuestion,
  settleOrchestrationDispatchTerminal,
  showOrchestrationDispatch,
  showOrchestrationRun,
  showOrchestrationTask,
} from "../../orchestration/index.js";
import { makePairingDatabaseOperations } from "../../pairing/index.js";
import { makePortLeaseStore } from "../../port-lease/index.js";
import { makePrincipalDatabaseOperations } from "../../principal/index.js";
import { makeProjectInstructionsDatabaseOperations } from "../../project-instructions/index.js";
import { makeProjectKnowledgeDatabaseOperations } from "../../project-knowledge/index.js";
import { makeProjectLinksDatabaseOperations } from "../../project-links/index.js";
import { makeProjectPageDatabaseOperations } from "../../project-page/index.js";
import { makeProjectWorkspaceDatabaseOperations } from "../../project-workspace/storage/index.js";
import {
  makeProviderCredentialLeaseAuthority,
  type ProviderPoolStore,
} from "../../provider/index.js";
import { makeReachDatabaseOperations } from "../../reach/index.js";
import { makeReferenceStore } from "../../reference/index.js";
import { makeRemoteNodeStore } from "../../remote/registry/index.js";
import {
  makeRoutineDatabaseOperations,
  oldestUnjudgedEvent,
} from "../../routine/index.js";
import {
  makeRunLedgerStore,
  readRunTaskStates,
  type RunLedgerStore,
} from "../../run-ledger/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import { makeSecretRecords } from "../../secret/index.js";
import { makeSessionBackgroundDatabaseOperations } from "../../session/background/index.js";
import { makeChildWakeDatabaseOperations } from "../../session/parent-wake/storage/index.js";
import { makePreviewProofs } from "../../session/preview-proof/index.js";
import {
  logAutoResumeOutcome,
  resumeWaitingTurn,
} from "../../session/resume/index.js";
import { makeSpawnCapsDatabaseOperations } from "../../session/spawn-caps/index.js";
import {
  makeSessionLifecycleDatabaseOperations,
  makeSessionTriageDatabaseOperations,
  makeSessionWorktreeStore,
  makeToolSelectionDatabaseOperations,
  stopSessionForHold,
  stopSessionsForRestore,
} from "../../session/storage/index.js";
import {
  listHoldFenceSessions,
  readSession,
  reportUnreadableFailures,
} from "../../session/storage/record/index.js";
import { makeSessionStreamDatabaseOperations } from "../../session/stream/index.js";
import { makeSupervisionDatabaseOperations } from "../../session/supervision/index.js";
import { readDueUsageLimitTurns } from "../../session/turn/storage/index.js";
import { deferUsageLimit } from "../../session/usage-limit/index.js";
import { makeSessionCredentialDatabaseOperations } from "../../session-credential/index.js";
import { makeProjectGuardDatabaseOperations } from "../../session-guard/index.js";
import { makeShipDatabaseOperations } from "../../ship/storage/index.js";
import { makeSkillsSyncDatabaseOperations } from "../../skills-sync/index.js";
import { sqliteCoordinationStoreLayer } from "../../store/index.js";
import { makeTeamWorkspaceDatabaseOperations } from "../../team-workspace/index.js";
import {
  acknowledgeLiveTerminalCreate,
  acknowledgeLiveTerminalNativeMutation,
  acquireLiveTerminalController,
  prepareLiveTerminalCreate,
  prepareLiveTerminalNativeMutation,
  readLiveTerminalLaunchContext,
  reconcileLiveTerminalControllerPolicy,
  recordLiveTerminalNativeOutcomeUnknown,
  recordLiveTerminalProcessSettlement,
  releaseLiveTerminalController,
  requestLiveTerminalController,
  showLiveTerminalControllerRequest,
} from "../../terminal/storage/commands/index.js";
import { createTerminal } from "../../terminal/storage/index.js";
import {
  claimLiveTerminalMutationDispatch,
  type LiveTerminalMutationIdentity,
  type LiveTerminalMutationRecord,
  markLiveTerminalMutationAttempted,
  prepareLiveTerminalRestart,
  type PrepareLiveTerminalRestartInput,
  readLiveTerminalAdoptionPoint,
  recordLiveTerminalRestartSourceCleanup,
} from "../../terminal/storage/live/index.js";
import {
  listTerminalEvents,
  listTerminals,
  readLiveTerminalSession,
  showTerminal,
} from "../../terminal/storage/record/index.js";
import { makeToolRulesService } from "../../tool-rules/index.js";
import { makeTriggerDatabaseOperations } from "../../trigger/index.js";
import {
  makeWebhookEngineStore,
  makeWebhooksDatabaseOperations,
  prepareHooksForPrune,
  SOURCE_KINDS,
} from "../../webhooks/index.js";
import {
  acquireObservationCommits,
  commitCommand,
  findPersistedCommand,
  getPersistedCommand,
  type ObservationCommitResource,
  type PersistedCommand,
  type PersistedCommandResult,
  withProposer,
} from "../journal/index.js";
import { LATEST_SCHEMA_VERSION, schemaTagForVersion } from "../schema/index.js";
import { storeConnection } from "../transaction/index.js";

import {
  type EventJournalHealth,
  type EventJournalStatus,
  makeEventJournalDatabaseOperations,
  makeEventJournalStatus,
} from "./event-journal-operations.js";
import {
  ensureOwnedRegularFile,
  prepareDatabaseFile,
  releaseDatabase,
} from "./file/index.js";
import {
  type AcpIntegrationDatabaseOperations,
  type ClaudeCodeIntegrationDatabaseOperations,
  type MaiaAgentIntegrationDatabaseOperations,
  makeIntegrationAuthorizationOperations,
  type PiIntegrationDatabaseOperations,
} from "./integration-authorization-operations.js";
import {
  backUpIfRequired,
  configureAndInspect,
  loadSqliteModule,
  makeOpenDatabase,
  migrateAndVerify,
  requireCompatibleStorage,
  scrubBackupsIfPending,
  type SqliteDatabase,
  storeMigrates,
} from "./open/index.js";
import type { NodeDatabaseOperations } from "./operations/index.js";
import {
  makePiRpcAuthorizationDatabaseOperations,
  type PiRpcAuthorizationDatabaseOperations,
} from "./pi-rpc-authorization-operations.js";
import { recoverNodeRuntimeStorage } from "./recovery.js";
import {
  type AppliedRestore,
  applyPendingRestore,
  clearPendingRestore,
  makeSnapshotDatabaseOperations,
  readHeldApprovals,
  recordAppliedRestore,
  type SnapshotDatabaseOperations,
  undoAppliedRestore,
} from "./restore/index.js";
import {
  makeSessionOperations,
  readSessionSettings,
  resumeWritersOf,
  type SessionSettings,
  withSessionWrite,
  wrapSessionRead,
} from "./session/index.js";
import {
  makeVoicePiRelayDatabaseOperations,
  type VoicePiRelayDatabaseOperations,
} from "./voice-pi-relay-operations.js";
export {
  type PersistedCommand,
  type PersistedCommandResult,
  persistedCommandSchema,
} from "../journal/index.js";

export type DatabaseHealth = {
  /** Retention state; absent when the connection has closed, the schema has no counters or the caller gave no time. */
  readonly events?: EventJournalHealth;
  /** `unavailable` once the connection closes, for instance when a failed rollback retired it. */
  readonly integrity: "ok" | "unavailable";
  readonly journalMode: "wal";
  readonly schemaTag: string;
  readonly schemaVersion: number;
};

export type NodeDatabaseResource = NodeDatabaseOperations &
  SnapshotDatabaseOperations &
  AcpIntegrationDatabaseOperations &
  ClaudeCodeIntegrationDatabaseOperations &
  MaiaAgentIntegrationDatabaseOperations &
  PiIntegrationDatabaseOperations &
  DiscoveryDatabaseOperations &
  PiRpcAuthorizationDatabaseOperations &
  VoicePiRelayDatabaseOperations & {
    /** Reads the connection now: a closed one is not healthy. */
    readonly health: (nowMs?: number) => DatabaseHealth;
    /** The Run ledger over executor Sessions (S19). */
    readonly runLedger: RunLedgerStore;
  };

const makeCommit = (database: SqliteDatabase, semaphore: Semaphore.Semaphore) =>
  Effect.fn("NodeDatabase.commit")(function* (
    input: PersistedCommand,
  ): Effect.fn.Return<PersistedCommandResult, NodeRuntimeError> {
    const recordedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* semaphore.withPermit(
      Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The Maia command could not be persisted.",
          ),
        try: () => commitCommand(database, input, recordedAt),
      }),
    );
  });

const makeObservationRecordReader = (database: SqliteDatabase) =>
  Effect.fn("NodeDatabase.listObservationRecords")(
    (input: { readonly afterCursor: string; readonly limit: number }) =>
      Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The Maia observation page could not be read.",
          ),
        try: () => listObservationRecords(database, input),
      }),
  );

const makeEventJournalSnapshotReader = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.fn("NodeDatabase.readEventJournalSnapshot")(
    (
      identities: readonly {
        readonly aggregateId: string;
        readonly aggregateType: string;
      }[],
    ) =>
      semaphore.withPermit(
        Effect.try({
          catch: (error) =>
            asNodeRuntimeError(
              error,
              "storage_failed",
              "The Maia event-journal snapshot could not be read.",
            ),
          try: () => readEventJournalSnapshot(database, identities),
        }),
      ),
  );

const makeCommandReader = (database: SqliteDatabase) =>
  Effect.fn("NodeDatabase.findCommand")(
    (input: {
      readonly actorId: string;
      readonly commandId: string;
      readonly method: string;
      readonly requestDigest: string;
    }) =>
      Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The Maia command receipt could not be read.",
          ),
        try: () => findPersistedCommand(database, input),
      }),
  );

const makeReceiptLister = (database: SqliteDatabase) =>
  Effect.fn("NodeDatabase.listReceipts")((input: ReceiptListParameters) =>
    Effect.try({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "storage_failed",
          "The Maia command receipt page could not be read.",
        ),
      try: () => listPersistedReceipts(database, input),
    }),
  );

const readOldestEventCursor = (database: SqliteDatabase) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Maia event journal bounds could not be read.",
      ),
    try: () =>
      readEventJournalSnapshot(database, []).oldestAvailableEventCursor,
  });

/** The receipt of a command ID; a denied bot proposal's command ID, which never runs, gives the person's decision. */
const readReceipt = (database: SqliteDatabase, commandId: string) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Maia command receipt could not be read.",
      ),
    try: () => {
      const persisted = getPersistedCommand(database, commandId);
      return persisted === undefined
        ? deniedProposalDecision(database, commandId)
        : { commandId, result: withProposer(database, persisted) };
    },
  });

const makeReceiptReader = (database: SqliteDatabase) =>
  Effect.fn("NodeDatabase.getReceipt")(function* (commandId: string) {
    const found = yield* readReceipt(database, commandId);
    if (found === undefined) return yield* Effect.fail(receiptNotFound());
    const oldestEventCursor = yield* readOldestEventCursor(database);
    return yield* Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted command receipt result is invalid.",
        ),
      try: () =>
        receiptResultFromCommand(
          found.commandId,
          found.result,
          oldestEventCursor,
        ),
    });
  });

const makeTerminalOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  NodeDatabaseResource,
  "createTerminal" | "listTerminalEvents" | "listTerminals" | "showTerminal"
> => ({
  createTerminal: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia terminal request could not be persisted.",
      (recordedAt) => createTerminal(database, input, recordedAt),
    ),
  listTerminalEvents: (input) =>
    wrapSessionRead(() => listTerminalEvents(database, input)),
  listTerminals: (input) =>
    wrapSessionRead(() => listTerminals(database, input)),
  showTerminal: (terminalId) =>
    wrapSessionRead(() => showTerminal(database, terminalId)),
});

type LiveTerminalStorageOperations = Pick<
  NodeDatabaseResource,
  | "acknowledgeLiveTerminalCreate"
  | "acknowledgeLiveTerminalNativeMutation"
  | "acquireLiveTerminalController"
  | "claimLiveTerminalMutationDispatch"
  | "markLiveTerminalMutationAttempted"
  | "prepareLiveTerminalCreate"
  | "prepareLiveTerminalNativeMutation"
  | "prepareLiveTerminalRestart"
  | "readLiveTerminalAdoptionPoint"
  | "readLiveTerminalLaunchContext"
  | "readLiveTerminalSession"
  | "reconcileLiveTerminalControllerPolicy"
  | "recordLiveTerminalNativeOutcomeUnknown"
  | "recordLiveTerminalProcessSettlement"
  | "recordLiveTerminalRestartSourceCleanup"
  | "releaseLiveTerminalController"
  | "requestLiveTerminalController"
  | "showLiveTerminalControllerRequest"
>;

type LiveTerminalAcknowledgementOperations = Pick<
  LiveTerminalStorageOperations,
  "acknowledgeLiveTerminalCreate" | "acknowledgeLiveTerminalNativeMutation"
>;

type LiveTerminalPreparationOperations = Pick<
  LiveTerminalStorageOperations,
  "prepareLiveTerminalCreate" | "prepareLiveTerminalNativeMutation"
>;

type LiveTerminalControllerOperations = Pick<
  LiveTerminalStorageOperations,
  | "acquireLiveTerminalController"
  | "reconcileLiveTerminalControllerPolicy"
  | "releaseLiveTerminalController"
  | "requestLiveTerminalController"
  | "showLiveTerminalControllerRequest"
>;

type LiveTerminalControllerMutationOperations = Pick<
  LiveTerminalControllerOperations,
  | "acquireLiveTerminalController"
  | "releaseLiveTerminalController"
  | "requestLiveTerminalController"
>;

type LiveTerminalControllerPolicyOperations = Pick<
  LiveTerminalControllerOperations,
  "reconcileLiveTerminalControllerPolicy" | "showLiveTerminalControllerRequest"
>;

type LiveTerminalSettlementOperations = Pick<
  LiveTerminalStorageOperations,
  | "recordLiveTerminalNativeOutcomeUnknown"
  | "recordLiveTerminalProcessSettlement"
>;

const makeLiveTerminalAcknowledgementOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): LiveTerminalAcknowledgementOperations => ({
  acknowledgeLiveTerminalCreate: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal creation acknowledgement could not be persisted.",
      (recordedAt) =>
        acknowledgeLiveTerminalCreate(database, { ...input, recordedAt }),
    ),
  acknowledgeLiveTerminalNativeMutation: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal native acknowledgement could not be persisted.",
      (recordedAt) =>
        acknowledgeLiveTerminalNativeMutation(database, {
          ...input,
          recordedAt,
        }),
    ),
});

const makeLiveTerminalPreparationOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): LiveTerminalPreparationOperations => ({
  prepareLiveTerminalCreate: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal creation could not be prepared.",
      (recordedAt) =>
        prepareLiveTerminalCreate(database, { ...input, recordedAt }),
    ),
  prepareLiveTerminalNativeMutation: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal native mutation could not be prepared.",
      (recordedAt) =>
        prepareLiveTerminalNativeMutation(database, { ...input, recordedAt }),
    ),
});

const makeLiveTerminalControllerMutationOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): LiveTerminalControllerMutationOperations => ({
  acquireLiveTerminalController: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal controller could not be acquired.",
      (recordedAt) =>
        acquireLiveTerminalController(database, { ...input, recordedAt }),
    ),
  releaseLiveTerminalController: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal controller could not be released.",
      (recordedAt) =>
        releaseLiveTerminalController(database, { ...input, recordedAt }),
    ),
  requestLiveTerminalController: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal controller request could not be persisted.",
      (recordedAt) =>
        requestLiveTerminalController(database, { ...input, recordedAt }),
    ),
});

const makeLiveTerminalControllerPolicyOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): LiveTerminalControllerPolicyOperations => ({
  reconcileLiveTerminalControllerPolicy: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal controller policy could not be reconciled.",
      (recordedAt) => {
        reconcileLiveTerminalControllerPolicy(database, {
          ...input,
          recordedAt,
        });
      },
    ),
  showLiveTerminalControllerRequest: (parameters) =>
    withSessionWrite(
      semaphore,
      "The live Terminal controller request could not be read.",
      (recordedAt) =>
        showLiveTerminalControllerRequest(database, parameters, recordedAt),
    ),
});

const makeLiveTerminalSettlementOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): LiveTerminalSettlementOperations => ({
  recordLiveTerminalNativeOutcomeUnknown: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal unknown native outcome could not be persisted.",
      (recordedAt) =>
        recordLiveTerminalNativeOutcomeUnknown(database, {
          ...input,
          recordedAt,
        }),
    ),
  recordLiveTerminalProcessSettlement: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal process settlement could not be persisted.",
      (recordedAt) =>
        recordLiveTerminalProcessSettlement(database, {
          ...input,
          recordedAt,
        }),
    ),
});

const makeLiveTerminalCommandOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  LiveTerminalStorageOperations,
  | "acknowledgeLiveTerminalCreate"
  | "acknowledgeLiveTerminalNativeMutation"
  | "acquireLiveTerminalController"
  | "prepareLiveTerminalCreate"
  | "prepareLiveTerminalNativeMutation"
  | "reconcileLiveTerminalControllerPolicy"
  | "recordLiveTerminalNativeOutcomeUnknown"
  | "recordLiveTerminalProcessSettlement"
  | "releaseLiveTerminalController"
  | "requestLiveTerminalController"
  | "showLiveTerminalControllerRequest"
> => ({
  ...makeLiveTerminalAcknowledgementOperations(database, semaphore),
  ...makeLiveTerminalPreparationOperations(database, semaphore),
  ...makeLiveTerminalControllerMutationOperations(database, semaphore),
  ...makeLiveTerminalControllerPolicyOperations(database, semaphore),
  ...makeLiveTerminalSettlementOperations(database, semaphore),
});

const persistLiveTerminalDispatchClaim = (
  database: SqliteDatabase,
  input: LiveTerminalMutationIdentity,
  recordedAt: string,
) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The live Terminal mutation could not cross its dispatch boundary.",
      ),
    try: () =>
      claimLiveTerminalMutationDispatch(database, { ...input, recordedAt }),
  });

const makeClaimLiveTerminalMutationDispatch = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.fn("NodeDatabase.claimLiveTerminalMutationDispatch")(function* (
    input: LiveTerminalMutationIdentity & {
      readonly verifyAuthority: Effect.Effect<void, NodeRuntimeError>;
    },
  ): Effect.fn.Return<LiveTerminalMutationRecord, NodeRuntimeError> {
    return yield* semaphore.withPermit(
      Effect.gen(function* () {
        yield* input.verifyAuthority;
        const recordedAt = DateTime.formatIso(yield* DateTime.now);
        return yield* persistLiveTerminalDispatchClaim(
          database,
          input,
          recordedAt,
        );
      }),
    );
  });

const makeMarkLiveTerminalMutationAttempted = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.fn("NodeDatabase.markLiveTerminalMutationAttempted")(function* (
    input: LiveTerminalMutationIdentity,
  ): Effect.fn.Return<LiveTerminalMutationRecord, NodeRuntimeError> {
    return yield* withSessionWrite(
      semaphore,
      "The live Terminal mutation attempt could not be persisted.",
      (recordedAt) =>
        markLiveTerminalMutationAttempted(database, { ...input, recordedAt }),
    );
  });

const makePrepareLiveTerminalRestart = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.fn("NodeDatabase.prepareLiveTerminalRestart")(function* (
    input: Omit<PrepareLiveTerminalRestartInput, "recordedAt">,
  ): Effect.fn.Return<LiveTerminalMutationRecord, NodeRuntimeError> {
    return yield* withSessionWrite(
      semaphore,
      "The live Terminal restart could not be prepared.",
      (recordedAt) =>
        prepareLiveTerminalRestart(database, { ...input, recordedAt }),
    );
  });

const makeReadLiveTerminalSession = (database: SqliteDatabase) =>
  Effect.fn("NodeDatabase.readLiveTerminalSession")(function* (
    terminalId: string,
  ) {
    return yield* wrapSessionRead(() =>
      readLiveTerminalSession(database, terminalId),
    );
  });

const makeReadLiveTerminalAdoptionPoint = (database: SqliteDatabase) =>
  Effect.fn("NodeDatabase.readLiveTerminalAdoptionPoint")(function* (
    terminalId: string,
  ) {
    return yield* wrapSessionRead(() =>
      readLiveTerminalAdoptionPoint(database, terminalId),
    );
  });

const makeReadLiveTerminalLaunchContext = (database: SqliteDatabase) =>
  Effect.fn("NodeDatabase.readLiveTerminalLaunchContext")(function* (
    workspaceId: string,
  ) {
    return yield* wrapSessionRead(() =>
      readLiveTerminalLaunchContext(database, workspaceId),
    );
  });

const makeRecordLiveTerminalRestartSourceCleanup = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.fn("NodeDatabase.recordLiveTerminalRestartSourceCleanup")(function* (
    input: LiveTerminalMutationIdentity & {
      readonly acknowledgementDigest: string;
    },
  ): Effect.fn.Return<LiveTerminalMutationRecord, NodeRuntimeError> {
    return yield* withSessionWrite(
      semaphore,
      "The live Terminal restart cleanup could not be persisted.",
      (recordedAt) =>
        recordLiveTerminalRestartSourceCleanup(database, {
          ...input,
          recordedAt,
        }),
    );
  });

const makeLiveTerminalStorageOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): LiveTerminalStorageOperations => ({
  ...makeLiveTerminalCommandOperations(database, semaphore),
  claimLiveTerminalMutationDispatch: makeClaimLiveTerminalMutationDispatch(
    database,
    semaphore,
  ),
  markLiveTerminalMutationAttempted: makeMarkLiveTerminalMutationAttempted(
    database,
    semaphore,
  ),
  prepareLiveTerminalRestart: makePrepareLiveTerminalRestart(
    database,
    semaphore,
  ),
  readLiveTerminalAdoptionPoint: makeReadLiveTerminalAdoptionPoint(database),
  readLiveTerminalLaunchContext: makeReadLiveTerminalLaunchContext(database),
  readLiveTerminalSession: makeReadLiveTerminalSession(database),
  recordLiveTerminalRestartSourceCleanup:
    makeRecordLiveTerminalRestartSourceCleanup(database, semaphore),
});

type OrchestrationOperations = Pick<
  NodeDatabaseResource,
  | "acknowledgeOrchestrationDelivery"
  | "cancelOrchestrationQuestion"
  | "checkOrchestrationInbox"
  | "createOrchestrationRun"
  | "listOrchestrationRuns"
  | "listOrchestrationTasks"
  | "openOrchestrationQuestion"
  | "replyOrchestrationQuestion"
  | "settleOrchestrationDispatchTerminal"
  | "showOrchestrationDispatch"
  | "showOrchestrationRun"
  | "showOrchestrationTask"
>;

const makeOrchestrationMailboxOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  OrchestrationOperations,
  "acknowledgeOrchestrationDelivery" | "checkOrchestrationInbox"
> => ({
  acknowledgeOrchestrationDelivery: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Delivery acknowledgement could not be persisted.",
      (recordedAt) =>
        acknowledgeOrchestrationDelivery(database, input, recordedAt),
    ),
  checkOrchestrationInbox: (parameters) =>
    withSessionWrite(
      semaphore,
      "The orchestration inbox could not be checked.",
      (recordedAt) => checkOrchestrationInbox(database, parameters, recordedAt),
    ),
});

const makeOrchestrationRunOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  OrchestrationOperations,
  | "createOrchestrationRun"
  | "listOrchestrationRuns"
  | "settleOrchestrationDispatchTerminal"
  | "showOrchestrationRun"
> => ({
  createOrchestrationRun: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Run could not be persisted.",
      (recordedAt) => createOrchestrationRun(database, input, recordedAt),
    ),
  listOrchestrationRuns: (parameters) =>
    wrapSessionRead(() => listOrchestrationRuns(database, parameters)),
  settleOrchestrationDispatchTerminal: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Dispatch settlement could not be persisted.",
      (recordedAt) =>
        settleOrchestrationDispatchTerminal(database, input, recordedAt),
    ),
  showOrchestrationRun: (runId) =>
    wrapSessionRead(() => showOrchestrationRun(database, runId)),
});

const makeOrchestrationDispatchShowOperation = (
  database: SqliteDatabase,
): Pick<OrchestrationOperations, "showOrchestrationDispatch"> => ({
  showOrchestrationDispatch: (parameters) =>
    wrapSessionRead(() => showOrchestrationDispatch(database, parameters)),
});

const makeOrchestrationTaskOperations = (
  database: SqliteDatabase,
): Pick<
  OrchestrationOperations,
  "listOrchestrationTasks" | "showOrchestrationTask"
> => ({
  listOrchestrationTasks: (parameters) =>
    wrapSessionRead(() => listOrchestrationTasks(database, parameters)),
  showOrchestrationTask: (parameters) =>
    wrapSessionRead(() => showOrchestrationTask(database, parameters)),
});

const makeOrchestrationQuestionOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  OrchestrationOperations,
  | "cancelOrchestrationQuestion"
  | "openOrchestrationQuestion"
  | "replyOrchestrationQuestion"
> => ({
  cancelOrchestrationQuestion: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Question cancellation could not be persisted.",
      (recordedAt) => cancelOrchestrationQuestion(database, input, recordedAt),
    ),
  openOrchestrationQuestion: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Question could not be opened.",
      (recordedAt) => openOrchestrationQuestion(database, input, recordedAt),
    ),
  replyOrchestrationQuestion: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Question reply could not be persisted.",
      (recordedAt) => replyOrchestrationQuestion(database, input, recordedAt),
    ),
});

const makeOrchestrationOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): OrchestrationOperations => ({
  ...makeOrchestrationMailboxOperations(database, semaphore),
  ...makeOrchestrationQuestionOperations(database, semaphore),
  ...makeOrchestrationDispatchShowOperation(database),
  ...makeOrchestrationRunOperations(database, semaphore),
  ...makeOrchestrationTaskOperations(database),
});

const databaseHealth = (
  database: SqliteDatabase,
  schemaVersion: number,
  /** Given when the caller asked for retention: none then means the journal is unreadable. */
  events?: Option.Option<EventJournalHealth>,
): DatabaseHealth => ({
  ...(events && Option.isSome(events) ? { events: events.value } : {}),
  integrity:
    database.isOpen && (events === undefined || Option.isSome(events))
      ? "ok"
      : "unavailable",
  journalMode: "wal",
  schemaTag: schemaTagForVersion(schemaVersion),
  schemaVersion,
});

/** What the Node that opens the resource tells it about itself. */
type AcquireOptions = {
  /** Reads the Node's stop request; absent, the Node never stops. */
  readonly stopping?: Effect.Effect<boolean>;
};

/** The schema version a resource opens at, with what the Node tells it. */
type OpenTarget = AcquireOptions & { readonly schemaVersion: number };

type ResourceCoreInput = AcquireOptions & {
  readonly database: SqliteDatabase;
  readonly eventStatus: EventJournalStatus;
  readonly paths: ResolvedProfilePaths;
  readonly schemaVersion: number;
  readonly semaphore: Semaphore.Semaphore;
};

// Stop waking readers before the connection closes.
const releaseResource = (
  input: ResourceCoreInput,
  observation: ObservationCommitResource,
) =>
  observation.close.pipe(
    Effect.andThen(releaseDatabase(input.database, input.paths.databasePath)),
  );

/** The board reads a Run ledger task's state through the ledger's own derivation. */
const boardStore = (input: ResourceCoreInput): BoardStore =>
  makeBoardStore({
    ...input,
    readLedgerRun: (runId) => readRunTaskStates(input.database, runId),
  });

/** The Node's browsers, receipted in this database on the Node semaphore. */
const browserServiceOf =
  (input: ResourceCoreInput) =>
  (browser: Omit<BrowserServiceInput, "database" | "semaphore">) =>
    makeBrowserService({
      ...browser,
      database: input.database,
      semaphore: input.semaphore,
    });

/** A settled request, answered or expired, resumes the cut turn that waited for it, as a start would. */
const resumeKeptTurn =
  (input: ResourceCoreInput, limit: number) =>
  ({ turnId }: { readonly turnId: string }) =>
    withSessionWrite(
      input.semaphore,
      "The automatic resume could not be persisted.",
      (recordedAt) =>
        resumeWaitingTurn(
          input.database,
          { limit, recordedAt, turnId },
          resumeWritersOf(input.database, recordedAt),
        ),
    ).pipe(
      Effect.flatMap((outcome) =>
        outcome === undefined ? Effect.void : logAutoResumeOutcome(outcome),
      ),
    );

/** Worker requests a person answers; a cut turn that waited on one resumes once it settles. */
const approvalStore = (input: ResourceCoreInput, autoResumeLimit: number) =>
  makeApprovalService({
    afterKeptSettled: resumeKeptTurn(input, autoResumeLimit),
    database: input.database,
    rules: makeToolRulesService(input).verdict,
    semaphore: input.semaphore,
    ...(input.stopping === undefined ? {} : { stopping: input.stopping }),
  });

/** Stores that own a domain's tables and serialize writes on the Node semaphore. */
const resourceStores = (input: ResourceCoreInput, autoResumeLimit: number) => ({
  approvals: approvalStore(input, autoResumeLimit),
  board: boardStore(input),
  makeBrowserService: browserServiceOf(input),
  makePortLeaseStore: (nodeEpoch: string) =>
    makePortLeaseStore({
      database: input.database,
      nodeEpoch,
      semaphore: input.semaphore,
    }),
  makeProviderCredentialLeaseAuthority: (store: ProviderPoolStore) =>
    makeProviderCredentialLeaseAuthority({
      database: input.database,
      semaphore: input.semaphore,
      store,
    }),
  references: makeReferenceStore({ database: input.database }),
  remoteNodes: makeRemoteNodeStore({
    database: input.database,
    semaphore: input.semaphore,
  }),
  runLedger: makeRunLedgerStore({
    database: input.database,
    semaphore: input.semaphore,
  }),
  toolRules: makeToolRulesService(input),
});

const resourceCore = (
  input: ResourceCoreInput,
  observation: ObservationCommitResource,
  autoResumeLimit: number,
) => {
  const stores = resourceStores(input, autoResumeLimit);
  return {
    ...stores,
    ...makeSnapshotDatabaseOperations(input.database, input.paths.databasePath),
    commit: makeCommit(input.database, input.semaphore),
    findCommand: makeCommandReader(input.database),
    getReceipt: makeReceiptReader(input.database),
    health: (nowMs?: number) =>
      databaseHealth(
        input.database,
        input.schemaVersion,
        nowMs === undefined ? undefined : input.eventStatus.health(nowMs),
      ),
    inbox: makeInboxService({ ...input, approvals: stores.approvals }),
    listObservationRecords: makeObservationRecordReader(input.database),
    listReceipts: makeReceiptLister(input.database),
    observationCommits: observation.signal,
    readEventJournalSnapshot: makeEventJournalSnapshotReader(
      input.database,
      input.semaphore,
    ),
    release: releaseResource(input, observation),
    secretRecords: makeSecretRecords(input),
  };
};

/** Session storage stays the owner of each stop an emergency hold makes. */
const makeEmergencyHoldOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): HoldDatabaseOperations =>
  makeHoldDatabaseOperations(database, semaphore, {
    list: listHoldFenceSessions,
    stop: stopSessionForHold,
  });

const makeSessionStorageOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
  settings: SessionSettings,
) => {
  const previewProofs = makePreviewProofs();
  return {
    deferUsageLimit: (input: Parameters<typeof deferUsageLimit>[1]) =>
      withSessionWrite(
        semaphore,
        "The Session usage limit could not be rescheduled.",
        (now) => {
          deferUsageLimit(database, input, now);
        },
      ),
    dueUsageLimitTurns: Effect.flatMap(DateTime.now, (now) =>
      wrapSessionRead(() =>
        readDueUsageLimitTurns(database, DateTime.formatIso(now)),
      ),
    ),
    ...makeSessionOperations(database, semaphore, settings),
    ...makeSessionLifecycleDatabaseOperations(database, semaphore, {
      maximumActiveSessions: settings.caps.maximumActiveSessions,
      proofs: previewProofs,
    }),
    ...makeSessionTriageDatabaseOperations(database, semaphore),
    ...makeSessionStreamDatabaseOperations(database, semaphore),
    previewProofs,
  };
};

/** Project instructions and spawn caps confirm with the Session storage's one set of preview proofs: a second set would retire its open previews. */
const makeSessionContextOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
  settings: SessionSettings,
) => {
  const session = makeSessionStorageOperations(database, semaphore, settings);
  const withProofs = {
    database,
    previewProofs: session.previewProofs,
    semaphore,
  };
  return {
    ...session,
    ...makeProjectInstructionsDatabaseOperations(withProofs),
    ...makeSpawnCapsDatabaseOperations(withProofs),
    ...makeSessionBackgroundDatabaseOperations(withProofs),
    ...makeSupervisionDatabaseOperations({ database, semaphore }),
    ...makeChildWakeDatabaseOperations({ database, semaphore }),
    ...makeTriggerDatabaseOperations({
      database,
      requirePullRequestTarget,
      semaphore,
    }),
    ...makeGoalDatabaseOperations(withProofs),
    ...makeShipDatabaseOperations(withProofs),
  };
};

/** Guards, holds, routines and Agent definitions: what a Project allows and schedules. */
const makeProjectPolicyOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
) => ({
  ...makeProjectGuardDatabaseOperations(database, semaphore),
  ...makeEmergencyHoldOperations(database, semaphore),
  ...makeRoutineDatabaseOperations(database, semaphore),
  ...makeAgentsDatabaseOperations(database, semaphore),
  ...makeGithubDatabaseOperations({ database, semaphore }),
  ...makeDriftDatabaseOperations({ database, semaphore }),
  ...makeProjectKnowledgeDatabaseOperations({ database, semaphore }),
  ...makeProjectPageDatabaseOperations({ database, semaphore }),
  ...makePairingDatabaseOperations(database, semaphore),
  ...makePrincipalDatabaseOperations(database, semaphore),
  ...makeReachDatabaseOperations(database, semaphore),
  ...makeNodeUpdateDatabaseOperations(database, semaphore),
  ...makeSkillsSyncDatabaseOperations(database, semaphore),
  ...makeWebhooksDatabaseOperations(database, semaphore),
  ...makeMcpServersDatabaseOperations(database, semaphore),
  ...makeProjectLinksDatabaseOperations(database, semaphore),
  ...makeEditorDatabaseOperations(database, semaphore),
  ...makeToolSelectionDatabaseOperations(database, semaphore),
});

type ContextConfiguration = SessionSettings & {
  /** Signs interaction list cursors; the coordination store keeps it. */
  readonly cursorSecret: string;
  readonly paths: ResolvedProfilePaths;
};

/** Each bounded context's storage operations over the one Node connection. */
const makeContextOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
  { cursorSecret, paths, ...settings }: ContextConfiguration,
) => ({
  ...makeIntegrationAuthorizationOperations(database, semaphore),
  ...makePiRpcAuthorizationDatabaseOperations(database, semaphore),
  ...makeExecutionDatabaseOperations(database, semaphore),
  ...makePlacementDatabaseOperations(database, semaphore),
  ...makeProjectWorkspaceDatabaseOperations(database, semaphore),
  ...makeProjectPolicyOperations(database, semaphore),
  ...makeSessionCredentialDatabaseOperations(database, semaphore),
  ...makeDiscoveryDatabaseOperations(database, semaphore),
  ...makeInteractionDatabaseOperations(database, semaphore, { cursorSecret }),
  ...makeConnectionDatabaseOperations({
    accountsDirectory: connectionAccountsDirectory(paths.stateDirectory),
    database,
    defaultAccountSessions: settings.caps.defaultAccountSessions,
    semaphore,
  }),
  ...makeOrchestrationOperations(database, semaphore),
  ...makeSessionContextOperations(database, semaphore, settings),
  sessionWorktrees: makeSessionWorktreeStore(database, semaphore),
  ...makeAgentPermissionDatabaseOperations(database, semaphore),
  ...makeTeamWorkspaceDatabaseOperations(database, semaphore),
  ...makeVoicePiRelayDatabaseOperations(database, semaphore),
  ...makeTerminalOperations(database, semaphore),
  ...makeLiveTerminalStorageOperations(database, semaphore),
});

const UNREADABLE_FAILURE_EVENTS = {
  session: {
    event: "maia.node.session_failure_unreadable",
    field: "sessionId",
  },
  turn: { event: "maia.node.turn_failure_unreadable", field: "turnId" },
} as const;

/**
 * Every Session or turn read, public or inside a write, drops a stored
 * failure the protocol cannot carry and warns once per record.
 */
const registerUnreadableFailureReporter = (database: SqliteDatabase) =>
  Effect.map(Effect.context(), (services) => {
    const run = Effect.runForkWith(services);
    reportUnreadableFailures(database, ({ id, kind }) => {
      const { event, field } = UNREADABLE_FAILURE_EVENTS[kind];
      run(Effect.logWarning(event, new Map([[field, id]])));
    });
  });

const makeEngineStore = (
  database: SqliteDatabase,
  key: Parameters<typeof makeJournalReader>[0]["key"],
  semaphore: Semaphore.Semaphore,
) =>
  makeWebhookEngineStore({
    database,
    key,
    readSession,
    semaphore,
    sourceKinds: new Set(SOURCE_KINDS),
  });

/** Loaded on the first events read, so an unsafe key fails event reads and nothing else. */
const loadCursorKey = (paths: ResolvedProfilePaths) =>
  makeCursorKeyLoader(join(paths.stateDirectory, "event-cursor.key")).pipe(
    Effect.map(Effect.provide(NodeFileSystem.layer)),
  );

/**
 * At the latest schema the coordination store, on this connection and its
 * write lock, records the secret; an older schema has no store and keeps it in
 * `storage_metadata` alone.
 */
const keepCursorSecret = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
  schemaVersion: number,
) =>
  (schemaVersion === LATEST_SCHEMA_VERSION
    ? ensureInteractionCursorSecret(database, semaphore).pipe(
        Effect.provide(
          sqliteCoordinationStoreLayer({
            database: storeConnection(database),
            writeLock: semaphore,
          }),
        ),
      )
    : keepMetadataCursorSecret(database, semaphore)
  ).pipe(
    Effect.mapError((error) =>
      error._tag === "MigrationRefused"
        ? asNodeRuntimeError(
            error,
            "storage_incompatible",
            "The coordination store's migration history does not match this Node.",
          )
        : asNodeRuntimeError(
            error,
            "storage_failed",
            "The coordination store could not keep the interaction cursor secret.",
          ),
    ),
  );

/**
 * The journal's prune and checkpoint. Each batch keeps the events an active
 * event routine has not judged, then readies every webhook before it deletes.
 */
const eventJournal = (input: {
  readonly cursorKey: Effect.Effect<Buffer, NodeRuntimeError>;
  readonly database: SqliteDatabase;
  readonly semaphore: Semaphore.Semaphore;
  readonly status: EventJournalStatus;
}) =>
  makeEventJournalDatabaseOperations(input.database, input.semaphore, {
    status: input.status,
    steps: Effect.map(input.cursorKey, (key) => ({
      beforeDelete: (through: bigint) => {
        prepareHooksForPrune(input.database, key, through);
      },
      keepFrom: () => oldestUnjudgedEvent(input.database),
    })),
  });

const makeResource = Effect.fn("NodeDatabase.makeResource")(function* (
  database: SqliteDatabase,
  paths: ResolvedProfilePaths,
  { schemaVersion, ...options }: OpenTarget,
) {
  const settings = yield* readSessionSettings;
  const semaphore = yield* Semaphore.make(1);
  yield* registerUnreadableFailureReporter(database);
  yield* recoverNodeRuntimeStorage(database, schemaVersion, paths);
  guardJournal(database);
  const cursorKey = yield* loadCursorKey(paths);
  const secret = yield* keepCursorSecret(database, semaphore, schemaVersion);
  const configuration = { ...settings, cursorSecret: secret, paths };
  const observation = yield* acquireObservationCommits(database);
  const eventStatus = makeEventJournalStatus(database);
  return {
    ...resourceCore(
      { ...options, database, eventStatus, paths, schemaVersion, semaphore },
      observation,
      settings.autoResumeLimit,
    ),
    admissionCaps: settings.caps,
    journalReader: makeJournalReader({ database, key: cursorKey }),
    turnAttachmentLimits: settings.attachmentLimits,
    webhookEngineStore: makeEngineStore(database, cursorKey, semaphore),
    ...eventJournal({ cursorKey, database, semaphore, status: eventStatus }),
    ...makeContextOperations(database, semaphore, configuration),
  } satisfies NodeDatabaseResource;
});

/**
 * Records a restore in the database it put in place, keeping the approvals
 * the database it replaced held, which sits beside the file this connection
 * opened.
 */
const recordRestore = (
  database: SqliteDatabase,
  restore: AppliedRestore,
  appliedAt: string,
) =>
  readHeldApprovals(database.location(), restore).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.flatMap((heldApprovals) =>
      Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The restored database could not record the restore.",
          ),
        try: () => {
          recordAppliedRestore(database, restore, {
            heldApprovals,
            recordedAt: appliedAt,
            stopSessions: stopSessionsForRestore,
          });
        },
      }),
    ),
  );

const initializeDatabase = Effect.fn("NodeDatabase.initialize")(function* (
  database: SqliteDatabase,
  paths: ResolvedProfilePaths,
  target: OpenTarget & { readonly restore?: AppliedRestore },
): Effect.fn.Return<NodeDatabaseResource, NodeRuntimeError> {
  const targetVersion = target.schemaVersion;
  const appliedAt = DateTime.formatIso(yield* DateTime.now);
  const currentVersion = yield* configureAndInspect(database);
  yield* backUpIfRequired({
    currentVersion,
    database,
    paths,
    storeMigrates: yield* storeMigrates(database, targetVersion),
    targetVersion,
  });
  yield* migrateAndVerify(database, targetVersion, appliedAt);
  if (target.restore !== undefined)
    yield* recordRestore(database, target.restore, appliedAt);
  yield* scrubBackupsIfPending(database, paths);
  if (targetVersion >= 14) {
    yield* Effect.try({
      catch: (error) =>
        asNodeRuntimeError(error, "storage_failed", "Pi recovery failed."),
      try: () => {
        recoverPiRpcAuthorizationStorage(database, appliedAt);
      },
    });
  }
  return yield* makeResource(database, paths, target);
});

const closeAfterFailedInitialization = (database: SqliteDatabase) =>
  Effect.sync(() => {
    try {
      database.close();
    } catch {
      return;
    }
  });

const validateTargetVersion = (
  targetVersion: number,
): Effect.Effect<void, NodeRuntimeError> =>
  Number.isSafeInteger(targetVersion) &&
  targetVersion >= 1 &&
  targetVersion <= LATEST_SCHEMA_VERSION
    ? Effect.void
    : Effect.fail(
        asNodeRuntimeError(
          undefined,
          "storage_failed",
          "The requested Maia database schema version is invalid.",
        ),
      );

const prepareDatabase = (
  paths: ResolvedProfilePaths,
  step: (databasePath: string) => Promise<void>,
) =>
  Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Maia database file could not be prepared.",
      ),
    try: () => step(paths.databasePath),
  });

/**
 * Opens a restored database. A failure to open, migrate or record it puts
 * the previous database back and names the step; success clears the
 * pending restore and keeps the replaced set as the rollback copy. When the
 * clear fails, the start releases the open database before it fails.
 */
const finishRestore = (
  databasePath: string,
  {
    restore,
    startedAt,
  }: { readonly restore: AppliedRestore; readonly startedAt: string },
  opened: Effect.Effect<NodeDatabaseResource, NodeRuntimeError>,
): Effect.Effect<NodeDatabaseResource, NodeRuntimeError> =>
  opened.pipe(
    Effect.catch((error) =>
      undoAppliedRestore(databasePath, restore, startedAt).pipe(
        Effect.andThen(
          Effect.fail(
            makeNodeRuntimeError(
              error.code,
              `The snapshot restore stopped at open; the Node put its previous database back. ${error.message}`,
            ),
          ),
        ),
      ),
    ),
    Effect.tap((resource) =>
      clearPendingRestore(databasePath).pipe(
        Effect.onError(() => Effect.ignore(resource.release)),
      ),
    ),
    Effect.provide(NodeFileSystem.layer),
  );

/** Applies a pending restore before `open` runs, then lets the open finish or undo it. */
const withPendingRestore = (
  databasePath: string,
  open: (
    restore?: AppliedRestore,
  ) => Effect.Effect<NodeDatabaseResource, NodeRuntimeError>,
) =>
  Effect.gen(function* () {
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const restore = yield* applyPendingRestore(databasePath, startedAt).pipe(
      Effect.provide(NodeFileSystem.layer),
    );
    if (restore === undefined) return yield* open();
    return yield* finishRestore(
      databasePath,
      { restore, startedAt },
      open(restore),
    );
  });

const makeAcquireAtVersion = (
  openDatabase: ReturnType<typeof makeOpenDatabase>,
) =>
  Effect.fn("NodeDatabase.acquireAtVersion")(function* (
    paths: ResolvedProfilePaths,
    targetVersion: number,
    options: AcquireOptions = {},
  ): Effect.fn.Return<NodeDatabaseResource, NodeRuntimeError> {
    yield* validateTargetVersion(targetVersion);
    return yield* withPendingRestore(paths.databasePath, (restore) =>
      Effect.gen(function* () {
        yield* prepareDatabase(paths, prepareDatabaseFile);
        yield* requireCompatibleStorage(paths.databasePath, targetVersion);
        yield* prepareDatabase(paths, ensureOwnedRegularFile);
        const database = yield* openDatabase(paths.databasePath);
        return yield* initializeDatabase(database, paths, {
          ...options,
          ...(restore === undefined ? {} : { restore }),
          schemaVersion: targetVersion,
        }).pipe(Effect.onError(() => closeAfterFailedInitialization(database)));
      }),
    );
  });

const makeNodeDatabase = Effect.gen(function* () {
  const load = yield* Effect.cached(loadSqliteModule);
  const acquireAtVersion = makeAcquireAtVersion(makeOpenDatabase(load));
  const acquire = Effect.fn("NodeDatabase.acquire")(
    (paths: ResolvedProfilePaths, options?: AcquireOptions) =>
      acquireAtVersion(paths, LATEST_SCHEMA_VERSION, options),
  );
  return {
    acquire,
    acquireAtVersion,
    preload: load.pipe(Effect.asVoid),
  };
});

export class NodeDatabase extends Context.Service<
  NodeDatabase,
  {
    readonly acquire: (
      paths: ResolvedProfilePaths,
      options?: AcquireOptions,
    ) => Effect.Effect<NodeDatabaseResource, NodeRuntimeError>;
    readonly preload: Effect.Effect<void, NodeRuntimeError>;
  }
>()("@maiaos/node/storage/NodeDatabase") {
  static readonly layer = Layer.effect(
    NodeDatabase,
    makeNodeDatabase.pipe(
      Effect.map(({ acquire, preload }) =>
        NodeDatabase.of({ acquire, preload }),
      ),
    ),
  );
}

export const nodeDatabaseInternals = {
  acquireAtVersion: (
    paths: ResolvedProfilePaths,
    targetVersion: number,
    options?: AcquireOptions,
  ) =>
    makeNodeDatabase.pipe(
      Effect.flatMap(({ acquireAtVersion }) =>
        acquireAtVersion(paths, targetVersion, options),
      ),
    ),
  databaseHealth,
  latestSchemaVersion: LATEST_SCHEMA_VERSION,
  schemaTagForVersion,
} as const;
