import type {
  CoordinatorToolOperation,
  LocalNodeCallMethod,
  LocalNodeRequestOptions,
} from "@maiaos/sdk";
import {
  agentsListParametersSchema,
  agentsShowParametersSchema,
  approvalListParametersSchema,
  approvalRespondParametersSchema,
  approvalShowParametersSchema,
  boardMessagePostParametersSchema,
  boardMessageReplyParametersSchema,
  boardPathReadParametersSchema,
  boardTaskClaimParametersSchema,
  boardTaskCompleteParametersSchema,
  boardTaskCreateParametersSchema,
  boardTaskFailParametersSchema,
  boardTaskListParametersSchema,
  boardTaskReleaseParametersSchema,
  boardTaskRenewParametersSchema,
  boardTaskShowParametersSchema,
  boardThreadShowParametersSchema,
  connectionDetectParametersSchema,
  connectionListParametersSchema,
  connectionModelsListParametersSchema,
  connectionShowParametersSchema,
  connectionUsageShowParametersSchema,
  containerIndexListParametersSchema,
  COORDINATOR_TOOL_OPERATIONS,
  discoverySessionsListParametersSchema,
  invocationContextShowParametersSchema,
  LOCAL_NODE_CALL_METHODS,
  type LocalNodeRequestMethod,
  localNodeRequestPayloadSchema,
  nodeUpdatePauseParametersSchema,
  nodeUpdateResumeParametersSchema,
  portLeaseAcquireParametersSchema,
  portLeaseListParametersSchema,
  portLeaseReleaseParametersSchema,
  portLeaseRenewParametersSchema,
  projectGuardShowParametersSchema,
  projectKnowledgeSearchParametersSchema,
  projectListParametersSchema,
  projectShowParametersSchema,
  receiptGetParametersSchema,
  routineListParametersSchema,
  routineRunsParametersSchema,
  routineShowParametersSchema,
  runLedgerCreateParametersSchema,
  runLedgerListParametersSchema,
  runLedgerTaskDispatchParametersSchema,
  runLedgerTaskListParametersSchema,
  runLedgerTaskSettleParametersSchema,
  runLedgerTaskShowParametersSchema,
  sessionArchiveParametersSchema,
  sessionCreateParametersSchema,
  sessionDiffParametersSchema,
  sessionEventsListParametersSchema,
  sessionHistoryReadParametersSchema,
  sessionInboxAckParametersSchema,
  sessionInboxCheckParametersSchema,
  sessionListParametersSchema,
  sessionMessageSendParametersSchema,
  sessionObserveParametersSchema,
  sessionResumeParametersSchema,
  sessionShowParametersSchema,
  sessionStartParametersSchema,
  sessionStopParametersSchema,
  turnCancelParametersSchema,
  turnInterruptParametersSchema,
  turnQueueListParametersSchema,
  turnSendParametersSchema,
  turnShowParametersSchema,
  turnWaitParametersSchema,
  workerToolDefinitions,
  workspaceListParametersSchema,
  workspaceShowParametersSchema,
} from "@maiaos/sdk";
import type { LocalNodeEffectClient } from "@maiaos/sdk/node/effect";
import { Effect, Predicate } from "effect";

import {
  type CliMutationRecovery,
  type CliNodeEffect,
  type CliNodeOperations,
  invalidNodeInput,
  type ParameterSchema,
} from "../local-node/index.js";

/** One coordinator tool call: check the arguments, then run one SDK operation. */
export type CoordinatorCall = (
  node: CliNodeOperations,
  input: unknown,
) => CliNodeEffect<unknown>;

/** A mutation whose outcome is unknown reports its command id for reconciliation. */
const recoveryOf = (input: unknown): CliMutationRecovery | undefined =>
  Predicate.hasProperty(input, "commandId") &&
  Predicate.isString(input.commandId)
    ? { commandId: input.commandId }
    : undefined;

const validated =
  <TParameters, TValue>(
    schema: ParameterSchema<TParameters>,
    run: (
      client: LocalNodeEffectClient,
      parameters: TParameters,
      options: LocalNodeRequestOptions,
    ) => Effect.Effect<TValue, unknown>,
  ): CoordinatorCall =>
  (node, input) =>
    node.runValidatedNodeOperation(input, schema, run, recoveryOf(input));

/** A tool without arguments: clients may omit them or send `{}`. */
const withoutArguments =
  (
    run: (
      client: LocalNodeEffectClient,
      options: LocalNodeRequestOptions,
    ) => Effect.Effect<unknown, unknown>,
  ): CoordinatorCall =>
  (node, input) =>
    input === undefined ||
    (Predicate.isObject(input) && Object.keys(input).length === 0)
      ? node.runNodeClientOperation(run)
      : invalidNodeInput();

const status = withoutArguments((client, options) => client.status(options));

type Payload = ReturnType<typeof localNodeRequestPayloadSchema.parse>;

const callBound: ReadonlySet<string> = new Set(LOCAL_NODE_CALL_METHODS);

const isCallPayload = (
  payload: Payload,
): payload is Extract<Payload, { readonly method: LocalNodeCallMethod }> =>
  callBound.has(payload.method);

const isCallBound = (
  operation: CoordinatorToolOperation,
): operation is CoordinatorToolOperation & LocalNodeCallMethod =>
  callBound.has(operation);

/** A descriptor-bound operation: the SDK's typed call, after the protocol checks its arguments. */
const typedCall =
  (method: LocalNodeCallMethod): CoordinatorCall =>
  (node, input) => {
    const payload = localNodeRequestPayloadSchema.safeParse({
      method,
      parameters: input,
    });
    if (!payload.success) return invalidNodeInput(payload.error);
    const { data } = payload;
    return isCallPayload(data)
      ? node.runNodeClientOperation(
          (client, options) =>
            client.call(data.method, data.parameters, options),
          recoveryOf(input),
        )
      : invalidNodeInput();
  };

/**
 * Each coordinator tool's SDK operation: a descriptor-bound one through the
 * typed call, the others by name. A registry test proves the map is complete.
 */
export const COORDINATOR_CALLS: ReadonlyMap<
  CoordinatorToolOperation,
  CoordinatorCall
> = new Map<CoordinatorToolOperation, CoordinatorCall>([
  ...COORDINATOR_TOOL_OPERATIONS.filter(isCallBound).map(
    (operation) => [operation, typedCall(operation)] as const,
  ),
  [
    "agents.list",
    validated(agentsListParametersSchema, (client, parameters, options) =>
      client.listAgents(parameters, options),
    ),
  ],
  [
    "agents.show",
    validated(agentsShowParametersSchema, (client, parameters, options) =>
      client.showAgent(parameters, options),
    ),
  ],
  [
    "approval.list",
    validated(approvalListParametersSchema, (client, parameters, options) =>
      client.listApprovals(parameters, options),
    ),
  ],
  [
    "approval.respond",
    validated(approvalRespondParametersSchema, (client, parameters, options) =>
      client.respondToApproval(parameters, options),
    ),
  ],
  [
    "approval.show",
    validated(approvalShowParametersSchema, (client, parameters, options) =>
      client.showApproval(parameters, options),
    ),
  ],
  [
    "connection.detect",
    validated(connectionDetectParametersSchema, (client, parameters, options) =>
      client.detectConnections(parameters, options),
    ),
  ],
  [
    "connection.list",
    validated(connectionListParametersSchema, (client, parameters, options) =>
      client.listConnections(parameters, options),
    ),
  ],
  [
    "connection.models.list",
    validated(
      connectionModelsListParametersSchema,
      (client, parameters, options) =>
        client.listConnectionModels(parameters, options),
    ),
  ],
  [
    "connection.show",
    validated(connectionShowParametersSchema, (client, parameters, options) =>
      client.showConnection(parameters, options),
    ),
  ],
  [
    "connection.usage.show",
    validated(
      connectionUsageShowParametersSchema,
      (client, parameters, options) =>
        client.showConnectionUsage(parameters, options),
    ),
  ],
  [
    "container.index.list",
    validated(
      containerIndexListParametersSchema,
      (client, parameters, options) =>
        client.listContainerIndex(parameters, options),
    ),
  ],
  [
    "discovery.sessions.list",
    validated(
      discoverySessionsListParametersSchema,
      (client, parameters, options) =>
        client.listDiscoveredSessions(parameters, options),
    ),
  ],
  ["node.status", status],
  [
    "node.update.pause",
    validated(nodeUpdatePauseParametersSchema, (client, parameters, options) =>
      client.pauseNodeUpdate(parameters, options),
    ),
  ],
  [
    "node.update.resume",
    validated(nodeUpdateResumeParametersSchema, (client, parameters, options) =>
      client.resumeNodeUpdate(parameters, options),
    ),
  ],
  [
    "node.update.show",
    withoutArguments((client, options) => client.showNodeUpdate(options)),
  ],
  [
    "port.lease.acquire",
    validated(portLeaseAcquireParametersSchema, (client, parameters, options) =>
      client.acquirePortLease(parameters, options),
    ),
  ],
  [
    "port.lease.list",
    validated(portLeaseListParametersSchema, (client, parameters, options) =>
      client.listPortLeases(parameters, options),
    ),
  ],
  [
    "port.lease.release",
    validated(portLeaseReleaseParametersSchema, (client, parameters, options) =>
      client.releasePortLease(parameters, options),
    ),
  ],
  [
    "port.lease.renew",
    validated(portLeaseRenewParametersSchema, (client, parameters, options) =>
      client.renewPortLease(parameters, options),
    ),
  ],
  [
    "project.guard.show",
    validated(projectGuardShowParametersSchema, (client, parameters, options) =>
      client.showProjectGuard(parameters, options),
    ),
  ],
  [
    "project.list",
    validated(projectListParametersSchema, (client, parameters, options) =>
      client.listProjects(parameters, options),
    ),
  ],
  [
    "project.show",
    validated(projectShowParametersSchema, (client, parameters, options) =>
      client.showProject(parameters, options),
    ),
  ],
  [
    "receipt.get",
    validated(receiptGetParametersSchema, (client, parameters, options) =>
      client.getReceipt(parameters, options),
    ),
  ],
  [
    "routine.list",
    validated(routineListParametersSchema, (client, parameters, options) =>
      client.listRoutines(parameters, options),
    ),
  ],
  [
    "routine.runs",
    validated(routineRunsParametersSchema, (client, parameters, options) =>
      client.listRoutineRuns(parameters, options),
    ),
  ],
  [
    "routine.show",
    validated(routineShowParametersSchema, (client, parameters, options) =>
      client.showRoutine(parameters, options),
    ),
  ],
  [
    "run.ledger.create",
    validated(runLedgerCreateParametersSchema, (client, parameters, options) =>
      client.createRunLedger(parameters, options),
    ),
  ],
  [
    "run.ledger.list",
    validated(runLedgerListParametersSchema, (client, parameters, options) =>
      client.listRunLedgers(parameters, options),
    ),
  ],
  [
    "run.ledger.task.dispatch",
    validated(
      runLedgerTaskDispatchParametersSchema,
      (client, parameters, options) =>
        client.dispatchRunLedgerTask(parameters, options),
    ),
  ],
  [
    "run.ledger.task.list",
    validated(
      runLedgerTaskListParametersSchema,
      (client, parameters, options) =>
        client.listRunLedgerTasks(parameters, options),
    ),
  ],
  [
    "run.ledger.task.settle",
    validated(
      runLedgerTaskSettleParametersSchema,
      (client, parameters, options) =>
        client.settleRunLedgerTask(parameters, options),
    ),
  ],
  [
    "run.ledger.task.show",
    validated(
      runLedgerTaskShowParametersSchema,
      (client, parameters, options) =>
        client.showRunLedgerTask(parameters, options),
    ),
  ],
  [
    "session.archive",
    validated(sessionArchiveParametersSchema, (client, parameters, options) =>
      client.archiveSession(parameters, options),
    ),
  ],
  [
    "session.create",
    validated(sessionCreateParametersSchema, (client, parameters, options) =>
      client.createSession(parameters, options),
    ),
  ],
  [
    "session.diff",
    validated(sessionDiffParametersSchema, (client, parameters, options) =>
      client.diffSession(parameters, options),
    ),
  ],
  [
    "session.events.list",
    validated(
      sessionEventsListParametersSchema,
      (client, parameters, options) =>
        client.listSessionEvents(parameters, options),
    ),
  ],
  [
    "session.history.read",
    validated(
      sessionHistoryReadParametersSchema,
      (client, parameters, options) =>
        client.readSessionHistory(parameters, options),
    ),
  ],
  [
    "session.list",
    validated(sessionListParametersSchema, (client, parameters, options) =>
      client.listSessions(parameters, options),
    ),
  ],
  [
    "session.observe",
    validated(sessionObserveParametersSchema, (client, parameters, options) =>
      client.observeSessions(parameters, options),
    ),
  ],
  [
    "session.resume",
    validated(sessionResumeParametersSchema, (client, parameters, options) =>
      client.resumeSession(parameters, options),
    ),
  ],
  [
    "session.show",
    validated(sessionShowParametersSchema, (client, parameters, options) =>
      client.showSession(parameters, options),
    ),
  ],
  [
    "session.start",
    validated(sessionStartParametersSchema, (client, parameters, options) =>
      client.startSession(parameters, options),
    ),
  ],
  [
    "session.stop",
    validated(sessionStopParametersSchema, (client, parameters, options) =>
      client.stopSession(parameters, options),
    ),
  ],
  [
    "turn.cancel",
    validated(turnCancelParametersSchema, (client, parameters, options) =>
      client.cancelTurn(parameters, options),
    ),
  ],
  [
    "turn.interrupt",
    validated(turnInterruptParametersSchema, (client, parameters, options) =>
      client.interruptTurn(parameters, options),
    ),
  ],
  [
    "turn.queue.list",
    validated(turnQueueListParametersSchema, (client, parameters, options) =>
      client.listTurnQueue(parameters, options),
    ),
  ],
  [
    "turn.send",
    validated(turnSendParametersSchema, (client, parameters, options) =>
      client.sendTurn(parameters, options),
    ),
  ],
  [
    "turn.show",
    validated(turnShowParametersSchema, (client, parameters, options) =>
      client.showTurn(parameters, options),
    ),
  ],
  [
    "turn.wait",
    validated(turnWaitParametersSchema, (client, parameters, options) =>
      client.waitTurns(parameters, options),
    ),
  ],
  [
    "workspace.list",
    validated(workspaceListParametersSchema, (client, parameters, options) =>
      client.listWorkspaces(parameters, options),
    ),
  ],
  [
    "workspace.show",
    validated(workspaceShowParametersSchema, (client, parameters, options) =>
      client.showWorkspace(parameters, options),
    ),
  ],
]);

/** Each coordinator tool on `node`'s Node, as `node` reaches it. */
export const callCoordinator =
  (node: CliNodeOperations) =>
  (
    operation: CoordinatorToolOperation,
    input: unknown,
  ): CliNodeEffect<unknown> => {
    const call = COORDINATOR_CALLS.get(operation);
    return call === undefined
      ? Effect.die(new Error(`No SDK call for ${operation}.`))
      : call(node, input);
  };

/** A Session's board tools: the Node names the Session as the claimant or the author. */
const BOARD_CALLS: readonly (readonly [
  LocalNodeRequestMethod,
  CoordinatorCall,
])[] = [
  [
    "board.message.post",
    validated(boardMessagePostParametersSchema, (client, parameters, options) =>
      client.postBoardMessage(parameters, options),
    ),
  ],
  [
    "board.message.reply",
    validated(
      boardMessageReplyParametersSchema,
      (client, parameters, options) =>
        client.replyToBoardMessage(parameters, options),
    ),
  ],
  [
    "board.path.read",
    validated(boardPathReadParametersSchema, (client, parameters, options) =>
      client.readBoardPath(parameters, options),
    ),
  ],
  [
    "board.task.claim",
    validated(boardTaskClaimParametersSchema, (client, parameters, options) =>
      client.claimBoardTask(parameters, options),
    ),
  ],
  [
    "board.task.complete",
    validated(
      boardTaskCompleteParametersSchema,
      (client, parameters, options) =>
        client.completeBoardTask(parameters, options),
    ),
  ],
  [
    "board.task.create",
    validated(boardTaskCreateParametersSchema, (client, parameters, options) =>
      client.createBoardTask(parameters, options),
    ),
  ],
  [
    "board.task.fail",
    validated(boardTaskFailParametersSchema, (client, parameters, options) =>
      client.failBoardTask(parameters, options),
    ),
  ],
  [
    "board.task.list",
    validated(boardTaskListParametersSchema, (client, parameters, options) =>
      client.listBoardTasks(parameters, options),
    ),
  ],
  [
    "board.task.release",
    validated(boardTaskReleaseParametersSchema, (client, parameters, options) =>
      client.releaseBoardTask(parameters, options),
    ),
  ],
  [
    "board.task.renew",
    validated(boardTaskRenewParametersSchema, (client, parameters, options) =>
      client.renewBoardTask(parameters, options),
    ),
  ],
  [
    "board.task.show",
    validated(boardTaskShowParametersSchema, (client, parameters, options) =>
      client.showBoardTask(parameters, options),
    ),
  ],
  [
    "board.thread.show",
    validated(boardThreadShowParametersSchema, (client, parameters, options) =>
      client.showBoardThread(parameters, options),
    ),
  ],
];

/**
 * The calls of every Session role follow the protocol role table, including
 * the context read and the mailbox. The orchestrator's tools are a superset of
 * the worker's; the server lists the ones of the credential's own role.
 */
export const WORKER_CALLS: ReadonlyMap<
  LocalNodeRequestMethod,
  CoordinatorCall
> = (() => {
  const available = new Map<LocalNodeRequestMethod, CoordinatorCall>(
    COORDINATOR_CALLS,
  );
  available.set(
    "context.show",
    validated(
      invocationContextShowParametersSchema,
      (client, parameters, options) =>
        client.showCurrentContext(parameters, options),
    ),
  );
  available.set(
    "approval.respond",
    validated(approvalRespondParametersSchema, (client, parameters, options) =>
      client.respondToApproval(parameters, options),
    ),
  );
  available.set(
    "session.inbox.ack",
    validated(sessionInboxAckParametersSchema, (client, parameters, options) =>
      client.acknowledgeSessionDelivery(parameters, options),
    ),
  );
  available.set(
    "session.inbox.check",
    validated(
      sessionInboxCheckParametersSchema,
      (client, parameters, options) =>
        client.checkSessionInbox(parameters, options),
    ),
  );
  available.set(
    "session.message.send",
    validated(
      sessionMessageSendParametersSchema,
      (client, parameters, options) =>
        client.sendSessionMessage(parameters, options),
    ),
  );
  BOARD_CALLS.forEach(([operation, call]) => {
    available.set(operation, call);
  });
  available.set(
    "project.knowledge.search",
    validated(
      projectKnowledgeSearchParametersSchema,
      (client, parameters, options) =>
        client.searchProjectKnowledge(parameters, options),
    ),
  );
  return new Map(
    workerToolDefinitions("orchestrator").map(({ operation }) => {
      const call = available.get(operation);
      if (call === undefined)
        throw new Error(`No worker SDK call for ${operation}.`);
      return [operation, call];
    }),
  );
})();
