import { Effect } from "effect";

import { RepositoryInspector } from "../project-workspace/repository/index.js";
import {
  makeSessionCredentialRequestExecutor,
  type NodeRequestExecutorInput,
} from "../runtime/node-api/request/index.js";
import {
  observeSessions,
  sessionListReads,
} from "../session/application/index.js";
import { queueMessageNotice } from "../session/self-wake/index.js";

import {
  executeChildSessionCreate,
  executeChildSessionDrive,
  executeLocalControlRequest,
  goalSteer,
  type LocalControlCommandContext,
  sessionBackgroundServices,
} from "./control-request.js";
import { githubRequestServicesOf } from "./feature-handlers.js";
import type { NodeApiResources } from "./node-api-resources.js";
import { configuredStatus, type StatusSessions } from "./node-status.js";
import {
  executeSessionPrincipalRequest,
  type SessionPrincipalServices,
  sessionToolReads,
} from "./session-request/index.js";

/** The installed vendor CLIs and the npm that installs and updates them. */
const vendorTools = (resources: NodeApiResources) => ({
  harnessInstaller: resources.harnessInstaller,
  vendorCli: resources.vendorCli,
});

/** The host's `gh` reader and the code host lists over it, where the Node composes them. */
const githubTools = ({
  codeHostListing,
  githubHost,
  prChecks,
}: NodeApiResources) => ({
  ...(githubHost === undefined ? {} : { githubHost }),
  ...(prChecks === undefined ? {} : { prChecks }),
  ...(codeHostListing === undefined ? {} : { codeHostListing }),
});

/** The Node's browser, when it runs one (BROWSER-1). */
const optionalBrowser = ({ browser }: NodeApiResources) =>
  browser === undefined ? {} : { browser };

const optionalControlServices = (resources: NodeApiResources) => ({
  ...optionalBrowser(resources),
  approvals: resources.database.approvals,
  availability: resources.availability,
  ...resources.headrooms,
  hostAuthority: resources.input.options.hostAuthority,
  reach: resources.reach,
  secrets: resources.secrets,
  skillsList: resources.skillsList,
  skillsSync: resources.skillsSync,
  teamWorkspace: resources.teamWorkspace,
  ...vendorTools(resources),
  ...(resources.discovery === undefined
    ? {}
    : { discovery: resources.discovery }),
  ...githubTools(resources),
  ...(resources.input.options.definitions === undefined
    ? {}
    : { definitions: resources.input.options.definitions }),
  ...(resources.executionCommand === undefined
    ? {}
    : { executionCommand: resources.executionCommand }),
  ...(resources.executionFileReader === undefined
    ? {}
    : { executionFileReader: resources.executionFileReader }),
  ...(resources.routinePrecheck === undefined
    ? {}
    : { routinePrecheck: resources.routinePrecheck }),
});

export const controlServices = (resources: NodeApiResources) =>
  ({
    codex: resources.codex,
    connectionUsage: resources.connectionUsage,
    database: resources.database,
    execution: resources.execution,
    executionWorktree: resources.executionWorktree,
    executors: resources.executors,
    gatewayModels: resources.gatewayModels,
    installedHarnesses: resources.installedHarnesses,
    maiaVersion: resources.input.options.version ?? "0.0.0",
    manager: resources.manager,
    monitor: resources.monitor,
    pi: resources.pi,
    portLeases: resources.portLeases,
    profile: resources.input.paths.profile,
    providerPools: resources.providerPools,
    remoteNodes: resources.remoteNodes,
    runtimeDirectory: resources.input.paths.runtimeDirectory,
    sessionWorktrees: resources.sessionWorktrees,
    stateDirectory: resources.input.paths.stateDirectory,
    status: configuredStatus(
      resources.input,
      resources.database,
      resources.manager,
    )(),
    terminal: resources.terminal,
    voiceOrchestrator: resources.voiceOrchestrator,
    ...optionalControlServices(resources),
  }) as const;

const executeControlRequest = (
  resources: NodeApiResources,
  request: Parameters<typeof executeLocalControlRequest>[1],
  context: LocalControlCommandContext,
) =>
  executeLocalControlRequest(controlServices(resources), request, context).pipe(
    Effect.provideService(RepositoryInspector, resources.inspector),
  );

/** The GitHub services a person's requests reach, for the Session's own pull requests, and the Node's browser. */
const optionalSessionServices = (resources: NodeApiResources) => {
  const github = githubRequestServicesOf(controlServices(resources));
  return {
    ...optionalBrowser(resources),
    ...(github === undefined ? {} : { github }),
  };
};

const sessionListServices = (resources: NodeApiResources) => ({
  ...sessionListReads(resources.database),
  executors: resources.executors,
  pi: resources.pi,
});

/** A Session's fork and switch proposals: previewed as the person, stored for them. */
const successorProposals = (
  resources: NodeApiResources,
): Pick<
  SessionPrincipalServices,
  "postToInbox" | "previewSuccessor" | "propose"
> => ({
  postToInbox: resources.database.inbox.post,
  previewSuccessor: (request) =>
    executeControlRequest(resources, request, {
      commandId: request.parameters.commandId,
    }),
  propose: resources.database.inbox.propose,
});

/** A Session's secret request cards, the store that decides whether a Session may post a request at all, and the one-use references and requests that spend a set secret. */
const secretRequests = (
  resources: NodeApiResources,
): Pick<
  SessionPrincipalServices,
  "secretRecords" | "secretStore" | "secretUse"
> => ({
  secretRecords: resources.database.secretRecords,
  secretStore: resources.secrets,
  ...(resources.secretUse === undefined
    ? {}
    : { secretUse: resources.secretUse }),
});

/** A Session's own Project: searches of its knowledge files and Sessions, and its Pages. */
const projectServices = (
  resources: NodeApiResources,
): Pick<
  SessionPrincipalServices,
  "pages" | "searchProjectKnowledge" | "searchSessions"
> => ({
  pages: resources.database,
  searchProjectKnowledge: resources.database.searchProjectKnowledge,
  searchSessions: resources.database.searchSessions,
});

/** A Session's mailbox; a new message wakes its recipient (B4). */
const sessionMailbox = (
  resources: NodeApiResources,
): Pick<SessionPrincipalServices, "mailbox" | "notifyMessageRecipient"> => ({
  mailbox: resources.database,
  notifyMessageRecipient: (recipientSessionId, messageId) =>
    queueMessageNotice(
      controlServices(resources),
      recipientSessionId,
      messageId,
    ),
});

const sessionPrincipalServices = (
  resources: NodeApiResources,
): SessionPrincipalServices => ({
  ...optionalSessionServices(resources),
  approvals: resources.database.approvals,
  background: sessionBackgroundServices(controlServices(resources)),
  board: resources.database.board,
  ...sessionToolReads(resources.database),
  createChild: (child, creator) =>
    executeChildSessionCreate(controlServices(resources), child, creator).pipe(
      Effect.provideService(RepositoryInspector, resources.inspector),
    ),
  driveChild: (child, actorId) =>
    executeChildSessionDrive(controlServices(resources), child, actorId).pipe(
      Effect.provideService(RepositoryInspector, resources.inspector),
    ),
  goals: resources.database,
  ...sessionMailbox(resources),
  portLeases: resources.portLeases,
  ...successorProposals(resources),
  readRoutines: resources.database.executeRoutineRequest,
  triggers: resources.database,
  ...projectServices(resources),
  ...secretRequests(resources),
  sessions: sessionListServices(resources),
  showProjectGuard: resources.database.showProjectGuard,
  showTurn: resources.database.showTurn,
  steerGoal: goalSteer(controlServices(resources)),
});

/**
 * Requests a Session authenticates with its own credential: the role gate,
 * then the operation scoped to that Session, under the same inspector.
 */
export const makeSessionRequestExecutor = (resources: NodeApiResources) =>
  makeSessionCredentialRequestExecutor({
    execute: (principal, request) =>
      executeSessionPrincipalRequest(
        sessionPrincipalServices(resources),
        principal,
        request,
      ),
    resolve: resources.sessionCredentials.resolve,
    status: configuredStatus(
      resources.input,
      resources.database,
      resources.manager,
    ),
  });

/** The live Sessions' last process measurements and records; a failed read names none. */
const statusSessions = (
  { database, executors, pi }: NodeApiResources,
  window: StatusSessions["window"],
): StatusSessions => ({
  record: (sessionId) =>
    database.showSession(sessionId).pipe(
      Effect.map(({ session }) => ({
        ...(session.containment === undefined
          ? {}
          : { containment: session.containment }),
        projectId: session.projectId,
        ...(session.title === undefined ? {} : { title: session.title }),
      })),
      Effect.catch(() => Effect.undefined),
    ),
  usage: observeSessions({ executors, pi }, {}).pipe(
    Effect.map(({ items }) =>
      items.flatMap(({ runtime, sessionId }) =>
        runtime?.process === undefined
          ? []
          : [{ ...runtime.process, sessionId }],
      ),
    ),
    Effect.orElseSucceed(() => []),
  ),
  window,
});

export const makeNodeRequestExecutorInput = (
  resources: NodeApiResources,
  window: StatusSessions["window"],
): NodeRequestExecutorInput => ({
  executeControlRequest: (request, commandId, invocationCredential) =>
    executeControlRequest(resources, request, {
      commandId,
      ...(invocationCredential === undefined ? {} : { invocationCredential }),
    }),
  localCredential: resources.secret.token,
  status: configuredStatus(
    { ...resources.input, sessions: statusSessions(resources, window) },
    resources.database,
    resources.manager,
  ),
});

export type { NodeApiRecordInput } from "./node-api-record.js";
export {
  createConnectionDescriptor,
  createReadyRecord,
} from "./node-api-record.js";
export type { NodeApiInput, NodeApiResources } from "./node-api-resources.js";
