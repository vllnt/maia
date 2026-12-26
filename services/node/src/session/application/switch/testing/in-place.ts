import { join } from "node:path";

import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import type { ExecutorRuntimeService } from "../../../../harness/conversation/index.js";
import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "../../../../harness/pi-managed/index.js";
import { makeExecutorRegistry } from "../../../../harness/registry/index.js";
import { sendWithTurnContext } from "../../../../harness/turn-context/index.js";
import { RepositoryInspector } from "../../../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import { grantConnectionToProject } from "../../../../testing/connection-access.js";
import { scopedConnection } from "../../../../testing/database-files.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../../../testing/fake-runtimes/index.js";
import { executeSessionRequest } from "../../../index.js";

import {
  actorId,
  openDatabase,
  projectId,
  startedAt,
  temporaryRoot,
  type TestDatabase,
} from "./node-database.js";
import type { Target } from "./successor.js";

type VendorActivationInput = Parameters<
  ExecutorRuntimeService["activateSession"]
>[0];
type AnyActivation =
  | {
      readonly input: PiManagedSessionActivationInput;
      readonly kind: "pi";
    }
  | {
      readonly input: VendorActivationInput;
      readonly kind: "vendor";
    };
/** How a test launch ends: it fails at once or later, never reports, or starts. */
export type LaunchMode = "async" | "stall" | "sync" | boolean;

/** What the in-place fixture can change about its executors and its Session. */
export type InPlaceOptions = {
  readonly failNextLaunch?: () => LaunchMode;
  /** Leaves the Session idle, never started. */
  readonly idle?: boolean;
  readonly readOnlyAcp?: boolean;
  readonly stopResult?: () => boolean;
};
type Launches = {
  readonly activations: AnyActivation[];
  readonly nextThread: () => number;
  readonly options?: InPlaceOptions;
};

const makeLaunches = (options?: InPlaceOptions): Launches => {
  let threadCounter = 0;
  return {
    activations: [],
    nextThread: () => {
      threadCounter += 1;
      return threadCounter;
    },
    ...(options ? { options } : {}),
  };
};

const activateVendor =
  (launches: Launches, label: string) => (input: VendorActivationInput) =>
    Effect.gen(function* () {
      launches.activations.push({ input, kind: "vendor" });
      const mode = launches.options?.failNextLaunch?.();
      if (mode === "stall") return;
      if (mode === "sync") {
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "configuration_invalid",
            "Simulated sync launch failure.",
          ),
        );
      }
      if (mode === "async" || mode === true) {
        yield* input.onFailed("activation_failed", {
          code: "provider_unavailable",
          message: "Simulated launch failure.",
        });
        return;
      }
      const thread = launches.nextThread();
      yield* input.onStarted({
        executableVersion: `${label}/1.0`,
        runtimeSessionId: `${label}_sess_${String(thread)}`,
        runtimeThreadId: `${label}_thread_${String(thread)}`,
      });
    });

const makeVendorRuntime = (
  launches: Launches,
  label: string,
  requireUsable?: ExecutorRuntimeService["requireUsable"],
): ExecutorRuntimeService => ({
  activateSession: activateVendor(launches, label),
  interruptRunningTurn: () => Effect.succeed({ acknowledged: true as const }),
  observeSessions: Effect.succeed([]),
  ...(requireUsable ? { requireUsable } : {}),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(launches.options?.stopResult?.() ?? true),
  wakeSession: () => Effect.void,
});

const activatePi =
  (launches: Launches) => (input: PiManagedSessionActivationInput) =>
    Effect.gen(function* () {
      launches.activations.push({ input, kind: "pi" });
      if (launches.options?.failNextLaunch?.()) {
        yield* input.onFailed("activation_failed", {
          code: "provider_unavailable",
          message: "Simulated Pi launch failure.",
        });
        return;
      }
      const thread = launches.nextThread();
      yield* input.onStarted({
        executableVersion: "managed-pi-worker/1",
        runtimeSessionId: `pi_sess_${String(thread)}`,
        runtimeThreadId: `pi_thread_${String(thread)}`,
      });
    });

const makePiRuntime = (launches: Launches): PiManagedRuntimeService => ({
  activateSession: activatePi(launches),
  interruptRunningTurn: () => Effect.succeed({ acknowledged: true as const }),
  restoresHistory: true,
  stopSession: () => Effect.succeed(launches.options?.stopResult?.() ?? true),
  wakeSession: () => Effect.void,
});

const denyWorktreeWrites: NonNullable<
  ExecutorRuntimeService["requireUsable"]
> = (access) =>
  access === "write"
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Read-only ACP target cannot edit worktree.",
        ),
      )
    : Effect.void;

const inPlaceRegistrations = (launches: Launches) => [
  testRegistration(
    EXECUTOR_IDS.claudeCode,
    makeVendorRuntime(launches, "claude"),
    { attachments: true, fork: false, turnStart: true },
  ),
  testRegistration(
    EXECUTOR_IDS.codex,
    makeVendorRuntime(
      launches,
      "codex",
      launches.options?.readOnlyAcp ? denyWorktreeWrites : undefined,
    ),
    { attachments: false, fork: false, turnStart: true },
  ),
];

const providerPools = () => ({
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
});

const accountOf = (database: TestDatabase) =>
  Effect.fn("sw1a2.account")(function* (
    name: string,
    executor: typeof EXECUTOR_IDS.claudeCode | typeof EXECUTOR_IDS.codex,
    configRootKind: "maia-managed" | "system-default" = "maia-managed",
  ) {
    const created = yield* database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: `cmd_conn_${name}`,
        configRootKind,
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

const inPlaceServices = (
  root: string,
  database: TestDatabase,
  launches: Launches,
) =>
  Effect.gen(function* () {
    return {
      adoptionGuard: () => Effect.void,
      database,
      executors: yield* makeExecutorRegistry(inPlaceRegistrations(launches)),
      inspector: RepositoryInspector.of({
        inspect: () => Effect.die("unexpected inspection"),
        revalidate: () => Effect.void,
      }),
      pi: makePiRuntime(launches),
      providerPools: providerPools(),
      runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
    };
  });

type InPlaceServices = Effect.Success<ReturnType<typeof inPlaceServices>>;

const startClaudeSession = (
  services: InPlaceServices,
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

/** One Node with a Claude account, a Codex account and a started Claude Session, plus a raw handle on its database. */
export const makeInPlaceFixture = (options?: InPlaceOptions) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(startedAt);
    const root = yield* temporaryRoot("maia-sw1a2-");
    const database = yield* openDatabase(root);
    const rawDb = yield* scopedConnection(join(root, "maia.sqlite"));
    const account = accountOf(database);
    const claudeConn = yield* account("claude-a", EXECUTOR_IDS.claudeCode);
    const codexConn = yield* account("codex-a", EXECUTOR_IDS.codex);
    const launches = makeLaunches(options);
    const services = yield* inPlaceServices(root, database, launches);
    const sessionId = yield* startClaudeSession(services, claudeConn, options);
    return {
      activations: launches.activations,
      claudeConn,
      codexConn,
      database,
      rawDb,
      services,
      sessionId,
    };
  });

type TurnResponse = {
  readonly costUsd: number;
  readonly text: string;
};

/** Claims the next queued turn on an activation, sends it with its turn context and completes it. */
export const runNextTurn = (
  activation: AnyActivation,
  delivered: Map<string, string>,
  response: TurnResponse,
) =>
  Effect.gen(function* () {
    const claimed = yield* activation.input.turns.claimNext();
    if (!claimed) return yield* Effect.die("Expected a queued turn.");
    let sentPrompt = "";
    yield* sendWithTurnContext({
      delivered,
      send: (prompt) =>
        Effect.gen(function* () {
          sentPrompt = prompt;
          yield* activation.input.turns.onStarted({
            runtimeTurnId: `rt_${claimed.id}`,
            turnId: claimed.id,
          });
        }),
      sources: activation.input.turnContext ?? [],
      text: claimed.input.text,
    });
    yield* activation.input.turns.onCompleted({
      reportedSessionCostUsd: response.costUsd,
      responseText: response.text,
      turnId: claimed.id,
    });
    return { claimed, sentPrompt };
  });

type InPlaceSwitchInput = {
  readonly commandId: string;
  readonly sessionId: string;
  readonly target: Target;
};

const previewInPlace = (services: InPlaceServices, input: InPlaceSwitchInput) =>
  Effect.gen(function* () {
    const minted = yield* executeSessionRequest(services, {
      method: "session.switch.preview",
      parameters: {
        commandId: input.commandId,
        mode: "in-place",
        sessionId: input.sessionId,
        target: input.target,
      },
    });
    if (minted.method !== "session.switch.preview")
      return yield* Effect.die("Switch preview expected.");
    return minted;
  });

const confirmInPlace = (
  services: InPlaceServices,
  minted: Effect.Success<ReturnType<typeof previewInPlace>>,
) =>
  Effect.gen(function* () {
    const result = yield* executeSessionRequest(services, {
      method: "session.switch.confirm",
      parameters: {
        commandId: minted.commandId,
        expectedRevision: minted.expectedRevision,
        inputDigest: minted.inputDigest,
        mode: "in-place",
        proof: minted.proof,
        sessionId: minted.sessionId,
        target: minted.target,
        validUntil: minted.validUntil,
      },
    });
    if (result.method !== "session.switch.confirm")
      return yield* Effect.die("Switch confirm expected.");
    return result;
  });

/** Previews and confirms an in-place switch, returning both results. */
export const inPlaceSwitch = (
  services: InPlaceServices,
  input: InPlaceSwitchInput,
) =>
  Effect.gen(function* () {
    const minted = yield* previewInPlace(services, input);
    const confirmed = yield* confirmInPlace(services, minted);
    return { confirm: confirmed, preview: minted };
  });
