import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LocalNodeRequestPayload, TurnWaitResult } from "@maiaos/protocol";
import { Effect, type Scope } from "effect";

import {
  type ExecutorRuntimes,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
  type SessionConversation,
} from "../../harness/conversation/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import {
  executeSessionRequest,
  executeTurnRequest,
} from "../../session/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import { executeRunLedgerRequest } from "../application.js";
import type { RunLedgerRequest, RunLedgerResult } from "../contract.js";

const actorId = "actor_local_user";

/** A brief containing a marker scripts the fake executor's answer. */
export const FAIL_MARKER = "[fail]";
export const FLAKY_MARKER = "[flaky]";
export const HANG_MARKER = "[hang]";

export type Swarm = {
  readonly database: NodeDatabaseResource;
  /** The SQLite file, for a second connection that inspects or sabotages it. */
  readonly databasePath: string;
  readonly executors: ExecutorRuntimes;
  /** Sessions whose executor fails to open, so their launch fails. */
  readonly failingSessions: Set<string>;
  /** Every prompt the fake executors received, in order. */
  readonly prompts: string[];
};

const healthyInspector = RepositoryInspector.of({
  inspect: () => Effect.die("The Run ledger never inspects a repository."),
  revalidate: () => Effect.void,
});

const executorFailure = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The fake executor failed the turn.",
  );

/** The answer a marker in the brief scripts. */
const scriptedSettlement = (message: string, firstFlaky: boolean) => {
  if (message.includes(HANG_MARKER)) return Effect.never;
  if (message.includes(FAIL_MARKER) || firstFlaky)
    return Effect.fail(executorFailure());
  return Effect.succeed({ responseText: `done: ${message}` });
};

/**
 * A scripted vendor executor at the conversation port every adapter
 * implements: it answers each prompt from the markers in its text.
 */
const conversation = (
  sessionId: string,
  prompts: string[],
  flakySeen: Set<string>,
): SessionConversation => ({
  binding: {
    runtimeSessionId: `runtime_session_${sessionId}`,
    runtimeThreadId: `runtime_thread_${sessionId}`,
  },
  failure: Effect.never,
  prompt: (input) =>
    Effect.sync(() => {
      prompts.push(input.message);
      const firstFlaky =
        input.message.includes(FLAKY_MARKER) && !flakySeen.has(input.message);
      flakySeen.add(input.message);
      return {
        requestId: input.requestId,
        settled: scriptedSettlement(input.message, firstFlaky),
      };
    }),
});

const makeFakeExecutors = (
  prompts: string[],
  failingSessions: ReadonlySet<string>,
) =>
  Effect.gen(function* () {
    const flakySeen = new Set<string>();
    const runtime =
      yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
        {
          executableVersion: "0.0.0-test",
          openConversation: ({ activation }) =>
            failingSessions.has(activation.sessionId)
              ? Effect.fail(executorFailure())
              : Effect.succeed(
                  conversation(activation.sessionId, prompts, flakySeen),
                ),
          runtimeName: "run_ledger_test_executor",
        },
        { requestIdFor: (turnId) => `ledger.${turnId}` },
      );
    const executors: ExecutorRuntimes = (kind) =>
      kind === "codex-cli" || kind === "claude-code" ? runtime : undefined;
    return executors;
  });

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-run-ledger-"));
  return {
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
  };
};

const temporaryProfile = Effect.acquireRelease(
  Effect.promise(makePaths),
  (created) =>
    Effect.promise(() =>
      rm(created.stateDirectory, { force: true, recursive: true }),
    ),
);

const openDatabase = (paths: ResolvedProfilePaths) =>
  Effect.acquireRelease(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
    (acquired) => Effect.orDie(acquired.release),
  );

/** A Node database in a temporary profile and fake Codex and Claude executors. */
export const withSwarm = <TValue>(
  use: (swarm: Swarm) => Effect.Effect<TValue, unknown, Scope.Scope>,
): Promise<TValue> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const paths = yield* temporaryProfile;
        const database = yield* openDatabase(paths);
        const prompts: string[] = [];
        const failingSessions = new Set<string>();
        const executors = yield* makeFakeExecutors(prompts, failingSessions);
        return yield* use({
          database,
          databasePath: paths.databasePath,
          executors,
          failingSessions,
          prompts,
        });
      }),
    ),
  );

let sequence = 0;
/** A process-unique suffix keeps command and runtime identifiers distinct. */
export const unique = (label: string): string => {
  sequence += 1;
  return `${label}_${String(sequence)}`;
};

/** A clean repository with its own file identities, so each name registers. */
const inspectedRepository = (rootPath: string) => {
  sequence += 1;
  const inode = BigInt(sequence) * 2n;
  return {
    branch: "main",
    dirty: false,
    gitCommonDirectory: `${rootPath}/.git`,
    gitCommonDirectoryIdentity: { device: 1n, inode: inode + 1n },
    headRevision: "c".repeat(40),
    rootIdentity: { device: 1n, inode },
    rootPath,
  };
};

export const registerWorkspace = (swarm: Swarm, name: string) =>
  Effect.gen(function* () {
    const parameters = {
      commandId: unique(`command_register_${name}`),
      expectedRevision: "0" as const,
      name,
      rootPath: `/repositories/${name}`,
    };
    const registered = yield* swarm.database.registerProject({
      actorId,
      inspected: inspectedRepository(parameters.rootPath),
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    });
    return {
      projectId: registered.project.id,
      workspaceId: registered.workspace.id,
    };
  });

/** Creates an account and grants it to the Project, so its Sessions may use it. */
export const createConnection = (
  swarm: Swarm,
  executor: "claude-code" | "codex-cli",
  projectId: string,
) =>
  Effect.gen(function* () {
    const result = yield* swarm.database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: unique("command_connection"),
        configRootKind: "maia-managed",
        executor,
        maxConcurrentSessions: 16,
        name: unique(executor).replaceAll("_", "-"),
      },
    });
    if (!("connection" in result))
      return yield* Effect.die("A Connection was expected.");
    const { connectionId } = result.connection;
    yield* grantConnectionToProject(swarm.database, {
      actorId,
      connectionId,
      projectId,
    });
    return connectionId;
  });

/** Grants an existing account to one more Project. */
export const grantToProject = (
  swarm: Swarm,
  connectionId: string,
  projectId: string,
) =>
  grantConnectionToProject(swarm.database, {
    actorId,
    connectionId,
    projectId,
  });

const sessionServices = (swarm: Swarm) => ({
  database: swarm.database,
  executors: swarm.executors,
  inspector: healthyInspector,
  runtime: { maiaVersion: "0.0.0-test", runtimeDirectory: "/tmp" },
});

/** Polls until `done`, failing after 10 seconds instead of hanging. */
export const pollUntil = <TValue, TError>(
  read: Effect.Effect<TValue, TError>,
  done: (value: TValue) => boolean,
): Effect.Effect<TValue, unknown> => {
  const once: Effect.Effect<TValue, TError> = read.pipe(
    Effect.flatMap((value) =>
      done(value)
        ? Effect.succeed(value)
        : Effect.sleep("2 millis").pipe(
            Effect.andThen(Effect.suspend(() => once)),
          ),
    ),
  );
  return once.pipe(Effect.timeout("10 seconds"));
};

/** Creates an idle executor Session on the account. */
export const createExecutorSession = (
  swarm: Swarm,
  input: { readonly connectionId: string; readonly workspaceId: string },
) =>
  Effect.gen(function* () {
    const created = yield* executeSessionRequest(sessionServices(swarm), {
      method: "session.create",
      parameters: {
        commandId: unique("command_session"),
        connectionId: input.connectionId,
        expectedRevision: "0",
        workspaceId: input.workspaceId,
      },
    });
    if (created.method !== "session.create")
      return yield* Effect.die("session.create");
    return created.session.id;
  });

/** Admits the Session and waits until its state is `until`. */
export const launchSession = (
  swarm: Swarm,
  sessionId: string,
  until: "failed" | "running" = "running",
) =>
  Effect.gen(function* () {
    yield* executeSessionRequest(sessionServices(swarm), {
      method: "session.start",
      parameters: {
        commandId: unique("command_start"),
        expectedRevision: "1",
        sessionId,
      },
    });
    yield* pollUntil(
      swarm.database.showSession(sessionId),
      (value) => value.session.state === until,
    );
    return sessionId;
  });

/** Creates an executor Session on the account and waits until it runs. */
export const startExecutorSession = (
  swarm: Swarm,
  input: { readonly connectionId: string; readonly workspaceId: string },
) =>
  Effect.flatMap(createExecutorSession(swarm, input), (sessionId) =>
    launchSession(swarm, sessionId),
  );

export const sessionRevision = (swarm: Swarm, sessionId: string) =>
  Effect.map(
    swarm.database.showSession(sessionId),
    (value) => value.session.revision,
  );

/**
 * One Run ledger request as the authenticated operator sends it, to a Node
 * with the fake executors or, with `executors: false`, without any runtime.
 */
export const ledger = (
  swarm: Swarm,
  request: RunLedgerRequest,
  options: { readonly executors?: false } = {},
): Effect.Effect<RunLedgerResult, NodeRuntimeError> =>
  executeRunLedgerRequest(
    {
      database: swarm.database,
      ...(options.executors === false ? {} : { executors: swarm.executors }),
      profile: "default",
    },
    request,
  );

export const sessionRequest = (
  swarm: Swarm,
  request: Parameters<typeof executeSessionRequest>[1],
) => executeSessionRequest(sessionServices(swarm), request);

export const turnRequest = (
  swarm: Swarm,
  request: Extract<
    LocalNodeRequestPayload,
    { readonly method: `turn.${string}` }
  >,
) =>
  executeTurnRequest(
    { database: swarm.database, executors: swarm.executors },
    request,
  );

/** Waits, 4 seconds per call, until any listed turn settles. */
export const waitAnyTurn = (
  swarm: Swarm,
  turnIds: readonly string[],
): Effect.Effect<TurnWaitResult, unknown> =>
  pollUntil(
    Effect.flatMap(
      turnRequest(swarm, {
        method: "turn.wait",
        parameters: {
          mode: "any",
          turnIds: [...turnIds],
          waitMilliseconds: 4000,
        },
      }),
      (result) =>
        result.method === "turn.wait"
          ? Effect.succeed(result)
          : Effect.die("turn.wait"),
    ),
    (result) => result.satisfied,
  );
