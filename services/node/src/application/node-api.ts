/**
 * What the Node API runs with: the readiness record and the connection
 * descriptor a running Node states, and the services its requests run with,
 * built from the Node's resources: a control request, and a request a Session
 * authenticates with its own credential.
 */
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  type NodeApiConnectionDescriptor,
  nodeApiConnectionDescriptorSchema,
  type NodeApiReadyRecord,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { AdminMonitorService } from "../admin-monitor/index.js";
import type { AgentDefinitionResolver } from "../agent/index.js";
import type { SkillsListService } from "../agents/index.js";
import type { BrowserService } from "../browser/index.js";
import type {
  ConnectionUsageService,
  GatewayModelsService,
  HarnessInstallerService,
  UpdateAvailability,
  VendorCliService,
} from "../connection/index.js";
import type { DiscoveryServices } from "../discovery/index.js";
import type {
  ExecutionCommandRunner,
  ExecutionFileReader,
  ExecutionSelection,
  ExecutionWorktreeGitAdapter,
} from "../execution/index.js";
import type { GithubHostReader } from "../github/host/index.js";
import type { PrChecksResource } from "../github/index.js";
import type { CodeHostListing } from "../github/listing/index.js";
import type { CodexRuntimeProbeService } from "../harness/codex/index.js";
import type { ExecutorRegistry } from "../harness/conversation/index.js";
import type { InstalledHarnessScanner } from "../harness/installed/index.js";
import type { PiManagedRuntimeService } from "../harness/pi-managed/index.js";
import type { PortLeaseService } from "../port-lease/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import type { ProviderPoolService } from "../provider/index.js";
import type { ReachService } from "../reach/index.js";
import type { RemoteNodeJobs } from "../remote/registry/index.js";
import type { RoutinePrecheckService } from "../routine/precheck/index.js";
import type { LocalCredentialResource } from "../runtime/index.js";
import type { NodeApiServerResource } from "../runtime/node-api/index.js";
import {
  makeSessionCredentialRequestExecutor,
  type NodeRequestExecutorInput,
} from "../runtime/node-api/request/index.js";
import type { ProcessResourceManager } from "../runtime/process/resource/index.js";
import type { SecretUseService } from "../secret/index.js";
import type { SecretStoreService } from "../secret-store/index.js";
import { makeContributorWindow } from "../session/admission/index.js";
import {
  observeSessions,
  sessionListReads,
} from "../session/application/index.js";
import type { HostAuthoritySetting } from "../session/host-authority/index.js";
import type { SessionWorktreeService } from "../session/index.js";
import { queueMessageNotice } from "../session/self-wake/index.js";
import type { SessionCredentials } from "../session-credential/index.js";
import type { SkillsSyncService } from "../skills-sync/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";
import type { TeamWorkspaceBootstrapService } from "../team-workspace/index.js";
import type { LiveTerminalRuntimeService } from "../terminal/live/index.js";
import type { VoiceOrchestratorService } from "../voice/index.js";

import {
  executeChildSessionCreate,
  executeChildSessionDrive,
  executeLocalControlRequest,
  goalSteer,
  type LocalControlCommandContext,
  sessionBackgroundServices,
} from "./control-request.js";
import { githubRequestServicesOf } from "./feature-handlers.js";
import type { Headrooms } from "./lifecycle-events.js";
import {
  configuredStatus,
  type StatusInput,
  type StatusSessions,
} from "./node-status.js";
import {
  executeSessionPrincipalRequest,
  type SessionPrincipalServices,
  sessionToolReads,
} from "./session-request.js";

export type NodeApiResources = {
  readonly availability: UpdateAvailability;
  readonly browser?: BrowserService;
  readonly codeHostListing?: CodeHostListing;
  readonly codex: CodexRuntimeProbeService;
  readonly connectionUsage?: ConnectionUsageService;
  readonly database: NodeDatabaseResource;
  readonly discovery?: Omit<DiscoveryServices, "database">;
  readonly execution: ExecutionSelection["Service"];
  readonly executionCommand?: ExecutionCommandRunner["Service"];
  readonly executionFileReader?: ExecutionFileReader["Service"];
  readonly executionWorktree: ExecutionWorktreeGitAdapter["Service"];
  readonly executors: ExecutorRegistry;
  readonly gatewayModels?: GatewayModelsService;
  readonly githubHost?: GithubHostReader;
  readonly harnessInstaller: HarnessInstallerService;
  readonly headrooms: Headrooms;
  readonly input: NodeApiInput;
  readonly inspector: RepositoryInspector["Service"];
  readonly installedHarnesses: InstalledHarnessScanner["Service"];
  readonly manager: ProcessResourceManager["Service"];
  readonly monitor: AdminMonitorService;
  readonly pi: PiManagedRuntimeService;
  readonly portLeases: PortLeaseService;
  /** What reads linked pull requests' checks for the Node's life. */
  readonly prChecks?: PrChecksResource;
  readonly providerPools: ProviderPoolService;
  readonly reach: ReachService;
  readonly remoteNodes: RemoteNodeJobs;
  readonly routinePrecheck?: RoutinePrecheckService;
  readonly secret: LocalCredentialResource;
  readonly secrets: SecretStoreService;
  /** A Session's one-use secret references and the requests that use them. */
  readonly secretUse?: SecretUseService;
  readonly sessionCredentials: SessionCredentials;
  readonly sessionWorktrees: SessionWorktreeService;
  readonly skillsList: SkillsListService;
  readonly skillsSync: SkillsSyncService;
  readonly teamWorkspace: TeamWorkspaceBootstrapService;
  readonly terminal: LiveTerminalRuntimeService;
  readonly vendorCli: VendorCliService;
  readonly voiceOrchestrator: VoiceOrchestratorService;
};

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
const statusSessions = ({
  database,
  executors,
  pi,
}: NodeApiResources): StatusSessions => ({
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
  window: makeContributorWindow(),
});

export const makeNodeRequestExecutorInput = (
  resources: NodeApiResources,
): NodeRequestExecutorInput => ({
  executeControlRequest: (request, commandId, invocationCredential) =>
    executeControlRequest(resources, request, {
      commandId,
      ...(invocationCredential === undefined ? {} : { invocationCredential }),
    }),
  localCredential: resources.secret.token,
  status: configuredStatus(
    { ...resources.input, sessions: statusSessions(resources) },
    resources.database,
    resources.manager,
  ),
});

/** What the request services read of the Node's start: its options, paths and lifecycle. */
export type NodeApiInput = StatusInput & {
  readonly options: {
    readonly definitions?: AgentDefinitionResolver["Service"];
    readonly hostAuthority?: HostAuthoritySetting;
    readonly version?: string;
  };
  readonly paths: {
    readonly profile: string;
    readonly runtimeDirectory: string;
    readonly stateDirectory: string;
  };
};

/** What the readiness record and the connection descriptor state about a running Node. */
export type NodeApiRecordInput = {
  readonly context: { readonly instanceId: string };
  readonly nodeApi: NodeApiServerResource;
  readonly paths: { readonly credentialPath: string; readonly profile: string };
  readonly startedAt: string;
};

const nodeApiEndpoint = (origin: string) => ({
  observationPath: NODE_API_OBSERVATION_PATH,
  operationPath: NODE_API_OPERATION_PATH,
  origin,
  transport: "http-websocket" as const,
});

export const createReadyRecord = (
  input: NodeApiRecordInput,
): NodeApiReadyRecord =>
  nodeApiReadyRecordSchema.parse({
    endpoint: nodeApiEndpoint(input.nodeApi.origin),
    instanceId: input.context.instanceId,
    kind: "maia.node-api.ready",
    lifecycle: "ready",
    pid: process.pid,
    profile: input.paths.profile,
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    startedAt: input.startedAt,
  });

export const createConnectionDescriptor = (
  input: NodeApiRecordInput,
): NodeApiConnectionDescriptor =>
  nodeApiConnectionDescriptorSchema.parse({
    credentialPath: input.paths.credentialPath,
    descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
    endpoint: nodeApiEndpoint(input.nodeApi.origin),
    instanceId: input.context.instanceId,
    kind: "maia.node-api.connection",
    lifecycle: "ready",
    lifecycleOwner: "desktop",
    pid: process.pid,
    profile: input.paths.profile,
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    startedAt: input.startedAt,
  });
