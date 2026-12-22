import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { localNodeStatusResultSchema } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { makePortLeaseService } from "../../port-lease/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { RoutinePrincipal } from "../../routine/runner/index.js";
import { makeSessionCredentialRequestExecutor } from "../../runtime/node-api/request/index.js";
import { unavailableProcessResourceManagerHealth } from "../../runtime/process/resource/index.js";
import { makeSecretUse, type SecretUseService } from "../../secret/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import { sessionListReads } from "../../session/application/index.js";
import { makeSessionCredentials } from "../../session-credential/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import {
  type ControlServices,
  executeChildSessionCreate,
  executeChildSessionDrive,
  executeLocalControlRequest,
  goalSteer,
  sessionBackgroundServices,
} from "../control-request.js";
import { githubRequestServicesOf } from "../feature-handlers.js";
import {
  executeRoutinePrincipalRequest,
  type RoutineScheduledRequest,
} from "../routine-request.js";
import {
  executeSessionPrincipalRequest,
  type SessionPrincipalServices,
} from "../session-request/index.js";

import { freePorts, inspector } from "./session-principal-fakes.js";

const status = localNodeStatusResultSchema.parse({
  instanceId: "instance_s18",
  lifecycle: "ready",
  method: "node.status",
  pid: 1,
  processResources: unavailableProcessResourceManagerHealth,
  profile: "test",
  startedAt: "2026-10-02T12:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v1",
    schemaVersion: 1,
  },
});

export const makeTestLeases = (database: NodeDatabaseResource) =>
  makePortLeaseService({
    probe: freePorts,
    range: { end: 41_099, start: 41_000 },
    store: database.makePortLeaseStore("instance_s18"),
  });

/** Credentials that resolve for the Sessions `run` marks as holding a runtime. */
const makeTestCredentials = (database: NodeDatabaseResource, root: string) =>
  Effect.gen(function* () {
    const active = new Set<string>();
    const credentials = yield* makeSessionCredentials(database, {
      activeSessions: Effect.sync(() => new Set(active)),
      files: yield* FileSystem.FileSystem.pipe(
        Effect.provide(NodeFileSystem.layer),
      ),
      nodePrivateRoot: join(root, "state"),
    });
    return { active, credentials };
  });

export type Credentials = Effect.Success<
  ReturnType<typeof makeSessionCredentials>
>;

type ExecutorInput = {
  readonly credentials: Credentials;
  readonly database: NodeDatabaseResource;
  readonly portLeases: NonNullable<ControlServices["portLeases"]>;
  readonly secretUse: SecretUseService;
  readonly services: ControlServices;
};

const optionalGithub = (services: ControlServices) => {
  const github = githubRequestServicesOf(services);
  return github === undefined ? {} : { github };
};

/** The Node API's fork and switch proposals, over these services. */
const successorProposals = (
  input: ExecutorInput,
): Pick<
  SessionPrincipalServices,
  "postToInbox" | "previewSuccessor" | "propose"
> => ({
  postToInbox: input.database.inbox.post,
  previewSuccessor: (request) =>
    executeLocalControlRequest(input.services, request, {
      commandId: request.parameters.commandId,
    }).pipe(Effect.provideService(RepositoryInspector, inspector)),
  propose: input.database.inbox.propose,
});

/** A Session's secret request cards and uses, and the fixture's store when it has one. */
const secretRequests = (
  input: ExecutorInput,
): Pick<
  SessionPrincipalServices,
  "secretRecords" | "secretStore" | "secretUse"
> => ({
  secretRecords: input.database.secretRecords,
  secretUse: input.secretUse,
  ...(input.services.secrets === undefined
    ? {}
    : { secretStore: input.services.secrets }),
});

/** A Session's lineage, subtree and tool selection, as the Node reads them. */
const lineageReads = (database: NodeDatabaseResource) => ({
  readLineage: database.readSessionLineage,
  readSubtree: database.readSessionSubtree,
  readToolSelection: database.readSessionWorkerToolSelection,
});

/** Creating and driving a child Session, against the test repository inspector. */
const childDrivers = (
  input: ExecutorInput,
): Pick<SessionPrincipalServices, "createChild" | "driveChild"> => ({
  createChild: (child, creator) =>
    executeChildSessionCreate(input.services, child, creator).pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
  driveChild: (child, actorId) =>
    executeChildSessionDrive(input.services, child, actorId).pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
});

const principalServices = (input: ExecutorInput): SessionPrincipalServices => ({
  ...optionalGithub(input.services),
  approvals: input.database.approvals,
  background: sessionBackgroundServices(input.services),
  board: input.database.board,
  capsAdmitChild: input.database.capsAdmitChildOf,
  ...childDrivers(input),
  goals: input.database,
  mailbox: input.database,
  pages: input.database,
  portLeases: input.portLeases,
  ...successorProposals(input),
  ...lineageReads(input.database),
  readRoutines: input.database.executeRoutineRequest,
  searchProjectKnowledge: input.database.searchProjectKnowledge,
  searchSessions: input.database.searchSessions,
  triggers: input.database,
  ...secretRequests(input),
  sessions: sessionListReads(input.database),
  showProjectGuard: input.database.showProjectGuard,
  showSession: input.database.showSession,
  showTurn: input.database.showTurn,
  steerGoal: goalSteer(input.services),
});

/** The requests a Session's secret use sent, each answered with an empty 200 and nothing sent anywhere. */
const fakeSecretHttp = () => {
  const seen: HttpClientRequest.HttpClientRequest[] = [];
  const client = HttpClient.make((request) => {
    seen.push(request);
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response("ok")),
    );
  });
  return { client, seen };
};

/**
 * The Session credentials over the fixture's database, and the Node's secret
 * use over its store, sending through the fake client.
 */
export const fixtureAccess = (
  database: NodeDatabaseResource,
  root: string,
  store: SecretStoreService,
) =>
  Effect.gen(function* () {
    const { active, credentials } = yield* makeTestCredentials(database, root);
    yield* credentials.publishOrigin("http://127.0.0.1:41999");
    const { client, seen } = fakeSecretHttp();
    const secretUse = yield* makeSecretUse({
      client,
      records: database.secretRecords,
      store,
    });
    return { active, credentials, secretHttp: seen, secretUse };
  });

/** The executor the Node API runs for a Session credential, over these services. */
export const sessionExecutor = (input: ExecutorInput) =>
  makeSessionCredentialRequestExecutor({
    execute: (principal, request) =>
      executeSessionPrincipalRequest(
        principalServices(input),
        principal,
        request,
      ),
    resolve: input.credentials.resolve,
    status: () => Effect.succeed(status),
  });

/** The operator's `connection.create` for one executor's test account. */
const createConnection = (
  database: NodeDatabaseResource,
  executor: "claude-code" | "codex-cli",
  maxConcurrentSessions: number,
) => {
  const claude = executor === "claude-code";
  return database.executeConnectionRequest("actor_local_user", {
    method: "connection.create",
    parameters: {
      commandId: `command_s18_connection${claude ? "_claude" : ""}`,
      configRootKind: "maia-managed",
      executor,
      maxConcurrentSessions,
      name: claude ? "claude" : "coder",
    },
  });
};

/** Creates an executor Connection (Codex unless told otherwise) with a Session cap and, unless told otherwise, grants it to the fixture's Project. */
const connectionHelper =
  (database: NodeDatabaseResource, projectId: string) =>
  (
    maxConcurrentSessions: number,
    {
      executor = "codex-cli",
      granted = true,
    }: {
      readonly executor?: "claude-code" | "codex-cli";
      readonly granted?: boolean;
    } = {},
  ) =>
    Effect.gen(function* () {
      const result = yield* createConnection(
        database,
        executor,
        maxConcurrentSessions,
      );
      const connectionId =
        "connection" in result ? result.connection.connectionId : "";
      if (granted)
        yield* grantConnectionToProject(database, {
          actorId: "actor_local_user",
          connectionId,
          projectId,
        });
      return connectionId;
    });

/** What the operator does: dispatch control requests, run a routine's scheduled request and create an executor Connection. */
export const operatorHelpers = (
  database: NodeDatabaseResource,
  services: ControlServices,
  projectId: string,
) => ({
  asRoutine: (principal: RoutinePrincipal, request: RoutineScheduledRequest) =>
    executeRoutinePrincipalRequest(services, principal, request).pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
  connection: connectionHelper(database, projectId),
  operator: (request: Parameters<typeof executeLocalControlRequest>[1]) =>
    executeLocalControlRequest(services, request, "correlation_s18").pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
});
