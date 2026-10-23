import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  type LocalNodeRequestPayload,
  localNodeStatusResultSchema,
  MAIA_PROTOCOL_VERSION,
} from "@maiaos/protocol";
import { Effect, Exit, Scope } from "effect";

import {
  makePortLeaseService,
  type PortProbe,
} from "../../port-lease/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import type { RoutinePrincipal } from "../../routine/index.js";
import { makeSessionCredentialRequestExecutor } from "../../runtime/node-api/request/index.js";
import { unavailableProcessResourceManagerHealth } from "../../runtime/process/resource/index.js";
import { makeSessionCredentials } from "../../session-credential/index.js";
import {
  NodeDatabase,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import {
  type ControlServices,
  executeChildSessionCreate,
  executeLocalControlRequest,
} from "../control-request.js";
import {
  executeRoutinePrincipalRequest,
  type RoutineScheduledRequest,
} from "../routine-request.js";
import { executeSessionPrincipalRequest } from "../session-request.js";

const inaccessible = (): never => {
  throw new Error("Session principal dispatch touched an unrelated service.");
};

const freePorts: PortProbe = {
  free: () => Effect.succeed(true),
  listening: () => Effect.succeed(false),
};

const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("Session principals must not inspect Git."),
  revalidate: () => Effect.void,
});

const registerProject = (database: NodeDatabaseResource, ordinal = 1n) => {
  const parameters = {
    commandId: `command_s18_project_${String(ordinal)}`,
    expectedRevision: "0" as const,
    name: `Swarm ${String(ordinal)}`,
    rootPath: `/repositories/swarm-${String(ordinal)}`,
  };
  return database.registerProject({
    actorId: "actor_local_user",
    inspected: {
      branch: "main",
      dirty: false,
      gitCommonDirectory: `${parameters.rootPath}/.git`,
      gitCommonDirectoryIdentity: { device: 1n, inode: ordinal * 2n },
      headRevision: "e".repeat(40),
      rootIdentity: { device: 1n, inode: ordinal * 2n - 1n },
      rootPath: parameters.rootPath,
    },
    parameters,
    requestDigest: projectWorkspaceRequestDigest({
      method: "project.register",
      parameters,
    }),
    verifyRepositoryIdentity: Effect.void,
  });
};

/** A second Project and Workspace beside the fixture's own; returns the Workspace ID. */
export const registerOtherWorkspace = (database: NodeDatabaseResource) =>
  Effect.map(registerProject(database, 2n), (other) => other.workspace.id);

const controlServices = (
  database: NodeDatabaseResource,
  root: string,
  portLeases: ControlServices["portLeases"],
): ControlServices => ({
  get codex(): never {
    return inaccessible();
  },
  database,
  get execution(): never {
    return inaccessible();
  },
  get installedHarnesses(): never {
    return inaccessible();
  },
  maiaVersion: "0.0.0-test",
  get monitor(): never {
    return inaccessible();
  },
  ...(portLeases === undefined ? {} : { portLeases }),
  profile: "test",
  runtimeDirectory: root,
  get terminal(): never {
    return inaccessible();
  },
});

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

const acquireDatabase = (root: string) =>
  Effect.gen(function* () {
    const store = yield* NodeDatabase;
    return yield* Effect.acquireRelease(
      store.acquire({
        connectionDescriptorPath: join(root, "connection.json"),
        credentialPath: join(root, "auth.token"),
        databasePath: join(root, "maia.sqlite"),
        endpointAddress: join(root, "node.sock"),
        lockPath: join(root, "instance.lock"),
        observabilityPath: join(root, "events.ndjson"),
        profile: "test",
        runtimeDirectory: root,
        stateDirectory: root,
        transport: "unix",
      }),
      (value) => value.release.pipe(Effect.orDie),
    );
  });

const acquireRoot = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-s18-"))),
  (path) =>
    Effect.sync(() => {
      rmSync(path, { force: true, recursive: true });
    }),
);

const acquireRaw = (root: string) =>
  Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(join(root, "maia.sqlite"))),
    (value) =>
      Effect.sync(() => {
        value.close();
      }),
  );

const makeTestLeases = (database: NodeDatabaseResource) =>
  makePortLeaseService({
    probe: freePorts,
    range: { end: 41_099, start: 41_000 },
    store: database.makePortLeaseStore("instance_s18"),
  });

/** Credentials that resolve for the Sessions `run` marks as holding a runtime. */
const makeTestCredentials = (database: NodeDatabaseResource) =>
  Effect.gen(function* () {
    const active = new Set<string>();
    const credentials = yield* makeSessionCredentials(database, {
      activeSessions: Effect.sync(() => new Set(active)),
    });
    return { active, credentials };
  });

type Credentials = Effect.Success<ReturnType<typeof makeSessionCredentials>>;

/** The executor the Node API runs for a Session credential, over these services. */
const sessionExecutor = (input: {
  readonly credentials: Credentials;
  readonly database: NodeDatabaseResource;
  readonly portLeases: NonNullable<ControlServices["portLeases"]>;
  readonly services: ControlServices;
}) =>
  makeSessionCredentialRequestExecutor({
    execute: (principal, request) =>
      executeSessionPrincipalRequest(
        {
          createChild: (child, creator) =>
            executeChildSessionCreate(input.services, child, creator).pipe(
              Effect.provideService(RepositoryInspector, inspector),
            ),
          mailbox: input.database,
          portLeases: input.portLeases,
          sessions: {
            attention: input.database.runLedger.attention,
            listSessions: input.database.listSessions,
          },
          showProjectGuard: input.database.showProjectGuard,
        },
        principal,
        request,
      ),
    resolve: input.credentials.resolve,
    status: () => Effect.succeed(status),
  });

type HelperInput = {
  readonly active: Set<string>;
  readonly credentials: Credentials;
  readonly execute: ReturnType<typeof sessionExecutor>;
  readonly raw: DatabaseSync;
};

const asSession =
  (input: HelperInput) =>
  (credential: Uint8Array, payload: LocalNodeRequestPayload) =>
    input
      .execute(
        {
          kind: "request",
          messageId: `request_s18_${randomBytes(8).toString("hex")}`,
          payload,
          protocolVersion: MAIA_PROTOCOL_VERSION,
        },
        Buffer.from(credential),
      )
      .pipe(Effect.map((outcome) => outcome.response.payload));

const sessionHelpers = (input: HelperInput) => ({
  asSession: asSession(input),
  /** A launch in its own scope; `end` closes it as the runtime's end would. */
  launch: (sessionId: string) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const environment = yield* input.credentials
        .launchEnvironment(sessionId)
        .pipe(Scope.provide(scope));
      return {
        credential: Buffer.from(
          environment.MAIA_SESSION_CREDENTIAL ?? "",
          "base64url",
        ),
        end: Scope.close(scope, Exit.void),
      };
    }),
  run: (sessionId: string) => {
    input.active.add(sessionId);
    input.raw
      .prepare(
        "UPDATE sessions SET state = 'running', revision = revision + 1 WHERE session_id = ?",
      )
      .run(sessionId);
  },
});

/** The operator's control dispatch and a routine's scheduler dispatch over these services. */
const dispatchers = (services: ControlServices) => ({
  asRoutine: (principal: RoutinePrincipal, request: RoutineScheduledRequest) =>
    executeRoutinePrincipalRequest(services, principal, request).pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
  operator: (request: Parameters<typeof executeLocalControlRequest>[1]) =>
    executeLocalControlRequest(services, request, "correlation_s18").pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
});

/**
 * A real Node database, credentials and lease service, with the operator's
 * control dispatch and the Session executor the Node API uses. `run` moves
 * a Session to `running` the way its launch would, on a second connection.
 */
export const sessionPrincipalFixture = Effect.gen(function* () {
  const root = yield* acquireRoot;
  const database = yield* acquireDatabase(root);
  const raw = yield* acquireRaw(root);
  const registered = yield* registerProject(database);
  const portLeases = yield* makeTestLeases(database);
  const services = controlServices(database, root, portLeases);
  const { active, credentials } = yield* makeTestCredentials(database);
  yield* credentials.publishOrigin("http://127.0.0.1:41999");
  const execute = sessionExecutor({
    credentials,
    database,
    portLeases,
    services,
  });
  return {
    ...sessionHelpers({ active, credentials, execute, raw }),
    ...dispatchers(services),
    credentials,
    database,
    projectId: registered.project.id,
    raw,
    sessionExecutor: execute,
    workspaceId: registered.workspace.id,
  };
}).pipe(Effect.provide(NodeDatabase.layer));
