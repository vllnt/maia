import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import type { ExecutorRuntimeService } from "../../../harness/conversation/index.js";
import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "../../../harness/pi-managed/index.js";
import { makeExecutorRegistry } from "../../../harness/registry/index.js";
import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import { LATEST_SCHEMA_VERSION } from "../../../storage/schema/index.js";
import { grantConnectionToProject } from "../../../testing/connection-access.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../testing/database.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../../testing/executor-registry.js";
import { executeSessionRequest } from "../requests.js";

/** The person every switch test acts as. */
export const actorId = "actor_local_user";
/** The Project the test Workspace belongs to. */
export const projectId = "project_01";
/** When every test clock starts. */
export const startedAt = Date.parse("2026-11-19T10:00:00.000Z");

/** What a switch names: an executor, an account, a model, or a mix of them. */
export type Target = {
  readonly connectionId?: string;
  readonly executor?: string;
  readonly model?: string;
};

/** How a test launch ends: it fails at once or later, never reports, or starts. */
export type LaunchMode = "async" | "stall" | "sync" | boolean;

/** What the in-place fixture can change about its executors. */
export type InPlaceOptions = {
  readonly failNextLaunch?: () => LaunchMode;
  /** Leaves the Session idle, never started. */
  readonly idle?: boolean;
  readonly readOnlyAcp?: boolean;
  readonly stopResult?: () => boolean;
};

/** One launch a test executor received. */
export type AnyActivation =
  | {
      readonly input: Parameters<ExecutorRuntimeService["activateSession"]>[0];
      readonly kind: "vendor";
    }
  | {
      readonly input: PiManagedSessionActivationInput;
      readonly kind: "pi";
    };

const nodePaths = (root: string) => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix" as const,
});

const seedDatabase = (path: string, root: string): void => {
  const seeded = makeMigratedTestDatabaseFile(path, sessionTestRecordedAt);
  try {
    seedSessionTestWorkspace(seeded, {
      projectId,
      revision: 2n,
      workspaceId: "workspace_01",
    });
    seedSessionTestPrimaryCheckout(seeded, {
      path: root,
      workspaceId: "workspace_01",
    });
  } finally {
    seeded.close();
  }
};

/** A Node database in `root` with one Workspace and its primary checkout. */
export const openSwitchDatabase = (root: string) =>
  Effect.gen(function* () {
    const paths = nodePaths(root);
    yield* Effect.sync(() => {
      seedDatabase(paths.databasePath, root);
    });
    return yield* Effect.acquireRelease(
      nodeDatabaseInternals.acquireAtVersion(paths, LATEST_SCHEMA_VERSION),
      (database) => database.release.pipe(Effect.orDie),
    );
  });

/** A temporary folder the scope removes. */
export const temporaryRoot = (prefix: string) =>
  Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), prefix))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  );

const accountIn = (
  database: NodeDatabaseResource,
  name: string,
  executor: typeof EXECUTOR_IDS.claudeCode | typeof EXECUTOR_IDS.codex,
) =>
  Effect.gen(function* () {
    const created = yield* database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: `cmd_conn_${name}`,
        configRootKind: "maia-managed",
        executor,
        maxConcurrentSessions: 4,
        name,
      },
    });
    if (!("connection" in created))
      return yield* Effect.die("Connection expected.");
    const { connectionId } = created.connection;
    yield* grantConnectionToProject(database, {
      actorId,
      connectionId,
      projectId,
    });
    return connectionId;
  });

type Launched = {
  readonly activations: AnyActivation[];
  readonly label: string;
  readonly next: () => number;
  readonly options?: InPlaceOptions;
};

const failed = (input: {
  readonly onFailed: AnyActivation["input"]["onFailed"];
}) =>
  input.onFailed("activation_failed", {
    code: "provider_unavailable",
    message: "Simulated launch failure.",
  });

const vendorLaunch =
  (launched: Launched): ExecutorRuntimeService["activateSession"] =>
  (input) =>
    Effect.gen(function* () {
      launched.activations.push({ input, kind: "vendor" });
      const mode = launched.options?.failNextLaunch?.();
      if (mode === "stall") return;
      if (mode === "sync")
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "configuration_invalid",
            "Simulated sync launch failure.",
          ),
        );
      if (mode === "async" || mode === true) return yield* failed(input);
      const count = String(launched.next());
      yield* input.onStarted({
        executableVersion: `${launched.label}/1.0`,
        runtimeSessionId: `${launched.label}_sess_${count}`,
        runtimeThreadId: `${launched.label}_thread_${count}`,
      });
    });

const vendorRuntime = (
  launched: Launched,
  requireUsable?: ExecutorRuntimeService["requireUsable"],
): ExecutorRuntimeService => ({
  activateSession: vendorLaunch(launched),
  interruptRunningTurn: () => Effect.succeed({ acknowledged: true as const }),
  observeSessions: Effect.succeed([]),
  ...(requireUsable ? { requireUsable } : {}),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(launched.options?.stopResult?.() ?? true),
  wakeSession: () => Effect.void,
});

const piRuntime = (launched: Launched): PiManagedRuntimeService => ({
  activateSession: (input) =>
    Effect.gen(function* () {
      launched.activations.push({ input, kind: "pi" });
      if (launched.options?.failNextLaunch?.()) return yield* failed(input);
      const count = String(launched.next());
      yield* input.onStarted({
        executableVersion: "managed-pi-worker/1",
        runtimeSessionId: `pi_sess_${count}`,
        runtimeThreadId: `pi_thread_${count}`,
      });
    }),
  interruptRunningTurn: () => Effect.succeed({ acknowledged: true as const }),
  restoresHistory: true,
  stopSession: () => Effect.succeed(launched.options?.stopResult?.() ?? true),
  wakeSession: () => Effect.void,
});

const readOnlyWrites: ExecutorRuntimeService["requireUsable"] = (access) =>
  access === "write"
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Read-only ACP target cannot edit worktree.",
        ),
      )
    : Effect.void;

const registrationsFor = (
  launched: (label: string) => Launched,
  options?: InPlaceOptions,
) => [
  testRegistration(EXECUTOR_IDS.claudeCode, vendorRuntime(launched("claude")), {
    attachments: true,
    fork: false,
    turnStart: true,
  }),
  testRegistration(
    EXECUTOR_IDS.codex,
    vendorRuntime(
      launched("codex"),
      options?.readOnlyAcp ? readOnlyWrites : undefined,
    ),
    { attachments: false, fork: false, turnStart: true },
  ),
];

const providerPools = {
  list: Effect.succeed({
    method: "provider.pool.list" as const,
    pools: [
      {
        availableCredentialCount: 1,
        credentialCount: 1,
        default: true,
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
    ],
    releaseQualified: false as const,
    schemaVersion: "maia.provider/v1" as const,
  }),
};

const recorder = (options?: InPlaceOptions) => {
  const activations: AnyActivation[] = [];
  let threads = 0;
  const next = () => (threads += 1);
  return {
    activations,
    launched: (label: string): Launched => ({
      activations,
      label,
      next,
      ...(options === undefined ? {} : { options }),
    }),
  };
};

const repositoryInspector = RepositoryInspector.of({
  inspect: () => Effect.die("unexpected inspection"),
  revalidate: () => Effect.void,
});

const servicesFor = (
  database: NodeDatabaseResource,
  root: string,
  options?: InPlaceOptions,
) =>
  Effect.gen(function* () {
    const { activations, launched } = recorder(options);
    const services = {
      adoptionGuard: () => Effect.void,
      database,
      executors: yield* makeExecutorRegistry(
        registrationsFor(launched, options),
      ),
      inspector: repositoryInspector,
      pi: piRuntime(launched("pi")),
      providerPools,
      runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
    };
    return { activations, services };
  });

const startedSession = (
  services: Effect.Success<ReturnType<typeof servicesFor>>["services"],
  connectionId: string,
  options?: InPlaceOptions,
) =>
  Effect.gen(function* () {
    const created = yield* executeSessionRequest(services, {
      method: "session.create",
      parameters: {
        commandId: "cmd_create_claude",
        connectionId,
        expectedRevision: "0",
        workspaceId: "workspace_01",
      },
    });
    if (created.method !== "session.create")
      return yield* Effect.die("Session create expected.");
    if (options?.idle === true) return created.session.id;
    yield* executeSessionRequest(services, {
      method: "session.start",
      parameters: {
        commandId: "cmd_start_claude",
        expectedRevision: created.session.revision,
        sessionId: created.session.id,
      },
    });
    return created.session.id;
  });

/**
 * One Node with a Claude Code and a Codex account and a running Claude Code
 * Session, its executors recording every launch, and the path of its
 * database for the rows a test reads.
 */
export const makeInPlaceNode = (options?: InPlaceOptions) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(startedAt);
    const root = yield* temporaryRoot("maia-sw1a2-");
    const database = yield* openSwitchDatabase(root);
    const claudeConn = yield* accountIn(
      database,
      "claude-a",
      EXECUTOR_IDS.claudeCode,
    );
    const codexConn = yield* accountIn(database, "codex-a", EXECUTOR_IDS.codex);
    const { activations, services } = yield* servicesFor(
      database,
      root,
      options,
    );
    const sessionId = yield* startedSession(services, claudeConn, options);
    return {
      activations,
      claudeConn,
      codexConn,
      database,
      databasePath: join(root, "maia.sqlite"),
      services,
      sessionId,
    };
  });

/** What the in-place Node gives a test. */
export type InPlaceNode = Effect.Success<ReturnType<typeof makeInPlaceNode>>;
