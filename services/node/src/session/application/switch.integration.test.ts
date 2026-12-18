import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "../../harness/pi-managed/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import {
  openTurnContext,
  sendWithTurnContext,
} from "../../harness/turn-context/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { nodeDatabaseInternals } from "../../storage/database/index.js";
import { LATEST_SCHEMA_VERSION } from "../../storage/schema/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/executor-registry.js";
import { sendTurnRequest } from "../turn/application/index.js";

import { executeSessionRequest } from "./requests.js";
import { switchDigest } from "./switch.js";

const actorId = "actor_local_user";
const projectId = "project_01";
const noTurns = "test-bare";
const startedAt = Date.parse("2026-11-19T10:00:00.000Z");

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A switch never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};
const registry = makeExecutorRegistry([
  testRegistration(EXECUTOR_IDS.codex, runtime),
  testRegistration(EXECUTOR_IDS.claudeCode, runtime),
  testRegistration(noTurns, runtime, {}),
]);
const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("unexpected inspection"),
  revalidate: () => Effect.die("unexpected revalidation"),
});

const openDatabase = (root: string) =>
  Effect.gen(function* () {
    const paths = {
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
    };
    yield* Effect.sync(() => {
      const seeded = makeMigratedTestDatabaseFile(
        paths.databasePath,
        sessionTestRecordedAt,
      );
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
    });
    return yield* Effect.acquireRelease(
      nodeDatabaseInternals.acquireAtVersion(paths, LATEST_SCHEMA_VERSION),
      (database) => database.release.pipe(Effect.orDie),
    );
  });

/** One Node with two accounts of the first executor and one of the second, and a Session on the first account. */
const fixture = Effect.gen(function* () {
  yield* TestClock.setTime(startedAt);
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-switch-"))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  );
  const database = yield* openDatabase(root);
  const account = Effect.fn("account")(function* (
    name: string,
    executor: typeof EXECUTOR_IDS.claudeCode | typeof EXECUTOR_IDS.codex,
  ) {
    const created = yield* database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: `command_${name}`,
        configRootKind: "maia-managed",
        executor,
        maxConcurrentSessions: 4,
        name,
      },
    });
    if (!("connection" in created))
      return yield* Effect.die("A connection was expected.");
    const { connectionId } = created.connection;
    yield* grantConnectionToProject(database, {
      actorId,
      connectionId,
      projectId,
    });
    return connectionId;
  });
  const first = yield* account("team-a", EXECUTOR_IDS.codex);
  const second = yield* account("team-b", EXECUTOR_IDS.codex);
  const other = yield* account("team-c", EXECUTOR_IDS.claudeCode);
  const services = {
    adoptionGuard: () => Effect.void,
    database,
    executors: yield* registry,
    inspector,
    runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
  };
  const created = yield* executeSessionRequest(services, {
    method: "session.create",
    parameters: {
      commandId: "command_source",
      connectionId: first,
      expectedRevision: "0",
      workspaceId: "workspace_01",
    },
  });
  if (created.method !== "session.create")
    return yield* Effect.die("A create result was expected.");
  return { first, other, second, services, source: created.session };
});

type Fixture = Effect.Success<typeof fixture>;
type Target = {
  readonly connectionId?: string;
  readonly executor?: string;
  readonly model?: string;
};

const preview = Effect.fn("preview")(function* (
  { services, source }: Fixture,
  target: Target,
  commandId = "command_switch",
) {
  const result = yield* executeSessionRequest(services, {
    method: "session.switch.preview",
    parameters: { commandId, sessionId: source.id, target },
  });
  if (result.method !== "session.switch.preview")
    return yield* Effect.die("A preview was expected.");
  return result;
});

type Preview = Effect.Success<ReturnType<typeof preview>>;

const confirmation = (minted: Preview) => ({
  commandId: minted.commandId,
  expectedRevision: minted.expectedRevision,
  inputDigest: minted.inputDigest,
  proof: minted.proof,
  sessionId: minted.sessionId,
  target: minted.target,
  validUntil: minted.validUntil,
});

const confirm = (
  { services }: Fixture,
  parameters: ReturnType<typeof confirmation>,
) =>
  executeSessionRequest(services, {
    method: "session.switch.confirm",
    parameters,
  });

const confirmed = Effect.fn("confirmed")(function* (
  context: Fixture,
  parameters: ReturnType<typeof confirmation>,
) {
  const result = yield* confirm(context, parameters);
  if (result.method !== "session.switch.confirm")
    return yield* Effect.die("A confirm result was expected.");
  return result;
});

const sessionCount = ({ services }: Fixture) =>
  services.database
    .listSessions({})
    .pipe(Effect.map((listed) => listed.items.length));

it.effect("previews a switch to the second account and persists nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const minted = yield* preview(context, {
      connectionId: context.second,
    });

    expect(minted).toMatchObject({
      expectedRevision: context.source.revision,
      method: "session.switch.preview",
      path: "context-handoff",
      sessionId: context.source.id,
      validUntil: "2026-11-19T10:00:30.000Z",
    });
    expect(minted.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(minted.proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "confirms a switch to each of two accounts of one executor under a create receipt",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const toSecond = yield* confirmed(
        context,
        confirmation(yield* preview(context, { connectionId: context.second })),
      );

      expect(toSecond).toMatchObject({
        delivery: "new",
        method: "session.switch.confirm",
        path: "context-handoff",
        receipt: {
          actorId,
          method: "session.create",
          target: { id: toSecond.session.id, type: "session" },
        },
        sourceSessionId: context.source.id,
      });
      expect(toSecond.session.executor).toEqual({
        connectionId: context.second,
        kind: EXECUTOR_IDS.codex,
      });
      expect(toSecond.session.labels).toEqual({
        ["fork-of"]: context.source.id,
        ["fork-path"]: "context-handoff",
      });
      expect(toSecond.handoff).toBeUndefined();

      const back = yield* confirmed(
        context,
        confirmation(
          yield* preview(
            { ...context, source: toSecond.session },
            { connectionId: context.first },
            "command_switch_back",
          ),
        ),
      );
      expect(back.session.executor?.connectionId).toBe(context.first);

      const shown = yield* context.services.database.showSession(
        context.source.id,
      );
      expect(shown.session).toMatchObject({
        executor: context.source.executor,
        revision: context.source.revision,
      });
      expect(yield* sessionCount(context)).toBe(3);
    }),
);

it.effect(
  "carries the source's role and parent wakes to its successor, so a worker's successor stays a worker (D-480)",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const created = Effect.fn("created")(function* (
        commandId: string,
        extra: { readonly role?: "worker"; readonly wakeOnChildSettle?: false },
      ) {
        const result = yield* executeSessionRequest(context.services, {
          method: "session.create",
          parameters: {
            commandId,
            connectionId: context.first,
            expectedRevision: "0",
            workspaceId: "workspace_01",
            ...extra,
          },
        });
        if (result.method !== "session.create")
          return yield* Effect.die("A create result was expected.");
        return result.session;
      });
      const sources = [
        yield* created("command_worker", { role: "worker" }),
        yield* created("command_quiet", { wakeOnChildSettle: false }),
        context.source,
      ];
      const successors = yield* Effect.forEach(sources, (source) =>
        Effect.gen(function* () {
          const switched = yield* confirmed(
            context,
            confirmation(
              yield* preview(
                { ...context, source },
                { connectionId: context.second },
                `command_switch_${source.id}`,
              ),
            ),
          );
          const { role } = yield* context.services.database.readSessionLineage(
            switched.session.id,
          );
          return [role, switched.session.wakeOnChildSettle];
        }),
      );
      expect(successors).toEqual([
        ["worker", undefined],
        ["orchestrator", undefined],
        ["orchestrator", true],
      ]);
    }),
);

it.effect("leaves the new executor's account to the Node", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const switched = yield* confirmed(
      context,
      confirmation(
        yield* preview(context, { executor: EXECUTOR_IDS.claudeCode }),
      ),
    );

    expect(switched.session.executor).toEqual({
      connectionId: context.other,
      kind: EXECUTOR_IDS.claudeCode,
    });
  }),
);

it.effect("replays a confirmed switch after its preview expires", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(
      yield* preview(context, { connectionId: context.second }),
    );
    const first = yield* confirmed(context, parameters);
    yield* TestClock.adjust("31 seconds");

    const retried = yield* confirmed(context, parameters);

    expect(retried).toMatchObject({
      delivery: "duplicate",
      receipt: { receiptId: first.receipt.receiptId },
    });
    expect(retried.session.id).toBe(first.session.id);
    expect(yield* sessionCount(context)).toBe(2);
  }),
);

it.effect(
  "previews a switch this command already created again on a full Node, so its retry replays",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const target = { connectionId: context.second };
      const first = yield* confirmed(
        context,
        confirmation(yield* preview(context, target)),
      );
      const full = {
        ...context,
        services: {
          ...context.services,
          database: {
            ...context.services.database,
            requireSuccessorStart: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "saturated",
                  "The active session capacity is exhausted.",
                  true,
                ),
              ),
          },
        },
      };

      const retried = yield* confirmed(
        full,
        confirmation(yield* preview(full, target)),
      );
      const other = yield* Effect.flip(preview(full, target, "command_other"));

      expect(retried.session.id).toBe(first.session.id);
      expect(retried.delivery).toBe("duplicate");
      expect(other.code).toBe("saturated");
      expect(yield* sessionCount(context)).toBe(2);
    }),
);

/** The preview of an in-place switch of the model alone, as its confirmation takes it. */
const modelPreview = Effect.fn("modelPreview")(function* ({
  services,
  source,
}: Fixture) {
  const result = yield* executeSessionRequest(services, {
    method: "session.switch.preview",
    parameters: {
      commandId: "command_model",
      mode: "in-place",
      sessionId: source.id,
      target: { model: "model-next" },
    },
  });
  if (result.method !== "session.switch.preview")
    return yield* Effect.die("A preview was expected.");
  return { ...confirmation(result), mode: "in-place" as const };
});

/** The fixture whose runtimes record each Session they stop or activate: a restart does both. */
const recordingRestarts = Effect.fn("recordingRestarts")(function* (
  context: Fixture,
) {
  const restarts: string[] = [];
  const record = (step: string) =>
    Effect.sync(() => {
      restarts.push(step);
    });
  const recording: ExecutorRuntimeService = {
    ...runtime,
    activateSession: () => record("activate"),
    stopSession: () => record("stop").pipe(Effect.as(true)),
  };
  const executors = yield* makeExecutorRegistry([
    testRegistration(EXECUTOR_IDS.codex, recording),
    testRegistration(EXECUTOR_IDS.claudeCode, recording),
    testRegistration(noTurns, recording, {}),
  ]);
  return {
    context: { ...context, services: { ...context.services, executors } },
    restarts,
  };
});

const modelOf = ({ services, source }: Fixture) =>
  services.database
    .showSession(source.id)
    .pipe(Effect.map(({ session }) => session));

describe("a same-account, model-only in-place switch", () => {
  it.effect(
    "changes the next turn's model with no restart, under the switch's receipt",
    () =>
      Effect.gen(function* () {
        const { context, restarts } = yield* recordingRestarts(yield* fixture);
        const before = yield* modelOf(context);

        const switched = yield* confirmed(
          context,
          yield* modelPreview(context),
        );

        expect(switched).toMatchObject({
          delivery: "new",
          mode: "in-place",
          receipt: {
            commandId: "command_model",
            method: "session.switch.confirm",
          },
          session: {
            executor: { connectionId: context.first, model: "model-next" },
            id: context.source.id,
            state: before.state,
          },
          sourceSessionId: context.source.id,
        });
        expect((yield* modelOf(context)).executor?.model).toBe("model-next");
        expect(restarts).toEqual([]);
        expect(yield* sessionCount(context)).toBe(1);
      }),
  );

  it.effect(
    "refuses a preview that expired or whose proof changed, and keeps the model",
    () =>
      Effect.gen(function* () {
        const context = yield* fixture;
        const before = yield* modelOf(context);
        const parameters = yield* modelPreview(context);

        const changed = yield* Effect.flip(
          confirm(context, { ...parameters, proof: "q".repeat(43) }),
        );
        yield* TestClock.adjust("31 seconds");
        const expired = yield* Effect.flip(confirm(context, parameters));

        [changed, expired].forEach((refused) => {
          expect(refused).toMatchObject({
            code: "storage_conflict",
            message:
              "The switch confirmation no longer matches its preview or has expired.",
          });
        });
        expect(yield* modelOf(context)).toEqual(before);
      }),
  );

  it.effect("replays a model switch it made after its preview expires", () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const parameters = yield* modelPreview(context);
      const first = yield* confirmed(context, parameters);
      yield* TestClock.adjust("31 seconds");

      const retried = yield* confirmed(context, parameters);

      expect(retried).toMatchObject({
        delivery: "duplicate",
        receipt: { receiptId: first.receipt.receiptId },
      });
      expect((yield* modelOf(context)).revision).toBe(first.session.revision);
    }),
  );
});

it.effect("refuses an expired preview and creates nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(
      yield* preview(context, { connectionId: context.second }),
    );
    yield* TestClock.adjust("31 seconds");

    const refused = yield* Effect.flip(confirm(context, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message:
        "The switch confirmation no longer matches its preview or has expired.",
    });
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses a confirmation that is not what this Node's preview minted",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const minted = confirmation(
        yield* preview(context, { connectionId: context.second }),
      );
      const forged = [
        { ...minted, proof: "A".repeat(43) },
        { ...minted, inputDigest: "0".repeat(64) },
        { ...minted, target: { connectionId: context.first } },
        { ...minted, validUntil: "2026-11-19T11:00:00.000Z" },
        { ...minted, commandId: "command_other" },
      ];

      const refused = yield* Effect.forEach(forged, (parameters) =>
        Effect.flip(confirm(context, parameters)),
      );

      expect(refused.map(({ code }) => code)).toEqual(
        forged.map(() => "storage_conflict"),
      );
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect("refuses a confirmation after the Session moved on", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(
      yield* preview(context, { connectionId: context.second }),
    );
    yield* executeSessionRequest(context.services, {
      method: "session.rename",
      parameters: {
        commandId: "command_rename",
        expectedRevision: context.source.revision,
        sessionId: context.source.id,
        title: "Renamed",
      },
    });

    const refused = yield* Effect.flip(confirm(context, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message: "The Session changed since the switch preview.",
      retryable: true,
    });
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses a switch to an executor without a turn start, naming the executor and the capability",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const target = { executor: noTurns };
      const forged = {
        commandId: "command_switch",
        expectedRevision: context.source.revision,
        inputDigest: "0".repeat(64),
        proof: "A".repeat(43),
        sessionId: context.source.id,
        target,
        validUntil: "2026-11-19T10:00:30.000Z",
      };

      const refusals = [
        yield* Effect.flip(preview(context, target)),
        yield* Effect.flip(confirm(context, forged)),
      ];

      refusals.forEach((refusal) => {
        expect(refusal.code).toBe("command_not_implemented");
        expect(refusal.message).toContain(`The ${noTurns} executor`);
        expect(refusal.message).toContain("cannot fork");
        expect(refusal.message).toContain("turnStart");
      });
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect("refuses a switch that leaves the Session where it runs", () =>
  Effect.gen(function* () {
    const context = yield* fixture;

    const refused = yield* Effect.flip(
      preview(context, { connectionId: context.first }),
    );

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message:
        "The Session already runs on that executor, connection and model.",
    });
  }),
);

it.effect("refuses an account the Node does not have at the preview", () =>
  Effect.gen(function* () {
    const context = yield* fixture;

    const refused = yield* Effect.flip(
      preview(context, { connectionId: "connection_missing" }),
    );

    expect(refused.code).toBe("resource_not_found");
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses at the preview an account of another executor, with the reason a create gives",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;

      const refused = yield* Effect.flip(
        preview(context, { connectionId: context.other }),
      );

      expect(refused).toMatchObject({
        code: "configuration_invalid",
        message: "The connection is a claude-code account, not codex-cli.",
      });
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

describe("SW1a2 in-place switch, Goal migration, Pi parity and durable fence", () => {
  type AnyActivation =
    | {
        readonly input: Parameters<
          ExecutorRuntimeService["activateSession"]
        >[0];
        readonly kind: "vendor";
      }
    | {
        readonly input: PiManagedSessionActivationInput;
        readonly kind: "pi";
      };

  const makeInPlaceFixture = (options?: {
    readonly failNextLaunch?: () => "async" | "sync" | boolean;
    readonly readOnlyAcp?: boolean;
    readonly stopResult?: () => boolean;
  }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "maia-sw1a2-"))),
        (path) =>
          Effect.promise(() => rm(path, { force: true, recursive: true })),
      );
      const database = yield* openDatabase(root);
      const dbPath = join(root, "maia.sqlite");
      const rawDb = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(dbPath)),
        (db) =>
          Effect.sync(() => {
            db.close();
          }),
      );
      const account = Effect.fn("sw1a2.account")(function* (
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
      const claudeConn = yield* account("claude-a", EXECUTOR_IDS.claudeCode);
      const codexConn = yield* account("codex-a", EXECUTOR_IDS.codex);
      const activations: AnyActivation[] = [];
      let threadCounter = 0;
      const makeVendorRuntime = (
        label: string,
        requireUsable?: ExecutorRuntimeService["requireUsable"],
      ): ExecutorRuntimeService => ({
        activateSession: (input) =>
          Effect.gen(function* () {
            activations.push({ input, kind: "vendor" });
            const mode = options?.failNextLaunch?.();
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
            threadCounter += 1;
            yield* input.onStarted({
              executableVersion: `${label}/1.0`,
              runtimeSessionId: `${label}_sess_${String(threadCounter)}`,
              runtimeThreadId: `${label}_thread_${String(threadCounter)}`,
            });
          }),
        interruptRunningTurn: () =>
          Effect.succeed({ acknowledged: true as const }),
        observeSessions: Effect.succeed([]),
        ...(requireUsable ? { requireUsable } : {}),
        steerRunningTurn: steerUnsupported,
        stopSession: () => Effect.succeed(options?.stopResult?.() ?? true),
        wakeSession: () => Effect.void,
      });
      const piRuntime: PiManagedRuntimeService = {
        activateSession: (input) =>
          Effect.gen(function* () {
            activations.push({ input, kind: "pi" });
            if (options?.failNextLaunch?.()) {
              yield* input.onFailed("activation_failed", {
                code: "provider_unavailable",
                message: "Simulated Pi launch failure.",
              });
              return;
            }
            threadCounter += 1;
            yield* input.onStarted({
              executableVersion: "managed-pi-worker/1",
              runtimeSessionId: `pi_sess_${String(threadCounter)}`,
              runtimeThreadId: `pi_thread_${String(threadCounter)}`,
            });
          }),
        interruptRunningTurn: () =>
          Effect.succeed({ acknowledged: true as const }),
        restoresHistory: true,
        stopSession: () => Effect.succeed(options?.stopResult?.() ?? true),
        wakeSession: () => Effect.void,
      };
      const registrations = [
        testRegistration(EXECUTOR_IDS.claudeCode, makeVendorRuntime("claude"), {
          attachments: true,
          fork: false,
          turnStart: true,
        }),
        testRegistration(
          EXECUTOR_IDS.codex,
          makeVendorRuntime(
            "codex",
            options?.readOnlyAcp
              ? (access) =>
                  access === "write"
                    ? Effect.fail(
                        makeNodeRuntimeError(
                          "command_not_implemented",
                          "Read-only ACP target cannot edit worktree.",
                        ),
                      )
                    : Effect.void
              : undefined,
          ),
          { attachments: false, fork: false, turnStart: true },
        ),
      ];
      const services = {
        adoptionGuard: () => Effect.void,
        database,
        executors: yield* makeExecutorRegistry(registrations),
        inspector: RepositoryInspector.of({
          inspect: () => Effect.die("unexpected inspection"),
          revalidate: () => Effect.void,
        }),
        pi: piRuntime,
        providerPools: {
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
        },
        runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
      };
      const created = yield* executeSessionRequest(services, {
        method: "session.create",
        parameters: {
          commandId: "cmd_create_claude",
          connectionId: claudeConn,
          expectedRevision: "0",
          workspaceId: "workspace_01",
        },
      });
      if (created.method !== "session.create")
        return yield* Effect.die("Session create expected.");
      yield* executeSessionRequest(services, {
        method: "session.start",
        parameters: {
          commandId: "cmd_start_claude",
          expectedRevision: created.session.revision,
          sessionId: created.session.id,
        },
      });
      return {
        activations,
        claudeConn,
        codexConn,
        database,
        rawDb,
        services,
        sessionId: created.session.id,
      };
    });

  const runNextTurn = (
    activation: AnyActivation,
    delivered: Map<string, string>,
    response: {
      readonly costUsd: number;
      readonly text: string;
    },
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

  const inPlaceSwitch = (
    services: Effect.Success<ReturnType<typeof makeInPlaceFixture>>["services"],
    input: {
      readonly commandId: string;
      readonly sessionId: string;
      readonly target: Target;
    },
  ) =>
    Effect.gen(function* () {
      const p = yield* executeSessionRequest(services, {
        method: "session.switch.preview",
        parameters: {
          commandId: input.commandId,
          mode: "in-place",
          sessionId: input.sessionId,
          target: input.target,
        },
      });
      if (p.method !== "session.switch.preview")
        return yield* Effect.die("Switch preview expected.");
      const parameters = { ...confirmation(p), mode: "in-place" as const };
      const c = yield* executeSessionRequest(services, {
        method: "session.switch.confirm",
        parameters,
      });
      if (c.method !== "session.switch.confirm")
        return yield* Effect.die("Switch confirm expected.");
      return { confirm: c, parameters, preview: p };
    });

  it.effect(
    "replays a model switch's receipt, before it reads the Session, after a move to Pi",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const switched = (commandId: string, target: Target) =>
          inPlaceSwitch(fx.services, {
            commandId,
            sessionId: fx.sessionId,
            target,
          });
        const model = yield* switched("cmd_model", { model: "model-next" });
        yield* switched("cmd_sw_pi", { executor: EXECUTOR_IDS.pi });
        yield* TestClock.adjust("31 seconds");
        const database = {
          ...fx.database,
          showSession: () => Effect.die("read"),
        };

        const replayed = yield* executeSessionRequest(
          { ...fx.services, database },
          { method: "session.switch.confirm", parameters: model.parameters },
        );

        expect(replayed).toMatchObject({
          delivery: "duplicate",
          receipt: { receiptId: model.confirm.receipt.receiptId },
        });
      }),
  );

  it.effect("replays a relaunching switch's receipt as a model switch", () =>
    Effect.gen(function* () {
      const fx = yield* makeInPlaceFixture();
      const { confirm, parameters } = yield* inPlaceSwitch(fx.services, {
        commandId: "cmd_sw_codex",
        sessionId: fx.sessionId,
        target: { connectionId: fx.codexConn, executor: EXECUTOR_IDS.codex },
      });

      const replayed = yield* fx.database.switchSessionModel({
        actorId,
        parameters: { ...parameters, model: "model-next" },
        requestDigest: switchDigest(actorId, parameters),
      });

      expect(replayed).toMatchObject({
        delivery: "duplicate",
        receipt: { receiptId: confirm.receipt.receiptId },
      });
    }),
  );

  it.effect(
    "round-trips Claude -> Codex -> Pi -> Claude on one Session with active Goal, DoD evidence, budget, queued turn, secret redaction and zero nesting",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const sid = fx.sessionId;
        const fakeSecret = ["sk-", "fake0123456789abcdef"].join("");
        const goalSet = yield* fx.database.executeGoalRequest(actorId, {
          method: "goal.set",
          parameters: {
            budget: { limit: 5, unit: "turns" },
            commandId: "cmd_goal_set",
            dod: [
              { text: "Write code" },
              { text: "Run tests" },
              { text: "Open PR" },
            ],
            sessionId: sid,
            text: "Ship SW1a2 cleanly.",
          },
        });
        expect(goalSet.method).toBe("goal.set");
        yield* fx.database.executeGoalRequest(actorId, {
          method: "goal.mark",
          parameters: {
            commandId: "cmd_goal_mark",
            evidence: "src/switch.ts committed",
            expectedRevision: "1",
            line: 1,
            sessionId: sid,
          },
        });

        const send = (commandId: string, text: string) =>
          Effect.gen(function* () {
            const { session } = yield* fx.database.showSession(sid);
            return yield* sendTurnRequest(
              fx.services,
              {
                method: "turn.send",
                parameters: {
                  commandId,
                  expectedRevision: session.revision,
                  input: { text, type: "text" },
                  sessionId: sid,
                },
              },
              actorId,
            );
          });

        // Turn 1 on Claude (with secret in response) + queued turn before switch.
        yield* send("cmd_t1", "Start the implementation.");
        const claudeAct1 = fx.activations[0];
        if (!claudeAct1) return yield* Effect.die("Missing Claude activation.");
        const claudeCtx1 = openTurnContext(claudeAct1.input.turnContext);
        const t1 = yield* runNextTurn(claudeAct1, claudeCtx1, {
          costUsd: 0.12,
          text: `Edited switch.ts with key=${fakeSecret}`,
        });
        expect(t1.sentPrompt).toContain("<maia-goal");
        expect(t1.sentPrompt).toContain("1. [x] Write code");
        const queuedBeforeSwitch = yield* send(
          "cmd_t2_queued",
          "Continue on Codex with tests.",
        );

        // Switch 1: Claude -> Codex (in-place).
        const sw1 = yield* inPlaceSwitch(fx.services, {
          commandId: "cmd_sw_codex",
          sessionId: sid,
          target: { connectionId: fx.codexConn, executor: EXECUTOR_IDS.codex },
        });
        expect(sw1.preview.goalCarried).toBe(true);
        expect(sw1.confirm.mode).toBe("in-place");
        expect(sw1.confirm.goalCarried).toBe(true);
        expect(sw1.confirm.session.id).toBe(sid);
        expect(sw1.confirm.receipt.method).toBe("session.switch.confirm");
        expect(sw1.confirm.session.executor?.kind).toBe(EXECUTOR_IDS.codex);

        // Queued turn survives and runs on Codex turn 1 with <maia-goal> + secret-safe handoff.
        const codexAct = fx.activations[1];
        if (codexAct?.kind !== "vendor")
          return yield* Effect.die("Missing Codex activation.");
        expect(codexAct.input.request.kind).toBe("start");
        const codexCtx = openTurnContext(codexAct.input.turnContext);
        const t2 = yield* runNextTurn(codexAct, codexCtx, {
          costUsd: 0.05,
          text: "Codex wrote integration tests.",
        });
        expect(t2.claimed.id).toBe(queuedBeforeSwitch.turn.id);
        expect(t2.sentPrompt).toContain("<maia-goal");
        expect(t2.sentPrompt).toContain("1. [x] Write code");
        expect(t2.sentPrompt).toContain("switched claude-code -> codex-cli");
        expect(t2.sentPrompt).not.toContain(fakeSecret);
        expect(t2.sentPrompt).toContain("[REDACTED]");
        // Stored input_text stays unmutated.
        expect(
          fx.rawDb
            .prepare(
              "SELECT input_text AS inputText FROM session_turns WHERE turn_id = ?",
            )
            .get(queuedBeforeSwitch.turn.id),
        ).toEqual({ inputText: "Continue on Codex with tests." });

        // Turn 2 in the SAME Codex activation receives NEITHER Goal nor handoff again.
        yield* send("cmd_t3", "Second Codex turn.");
        const t3 = yield* runNextTurn(codexAct, codexCtx, {
          costUsd: 0.08,
          text: "Second Codex response.",
        });
        expect(t3.sentPrompt).toBe("Second Codex turn.");

        // Switch 2: Codex -> Pi (in-place).
        const sw2 = yield* inPlaceSwitch(fx.services, {
          commandId: "cmd_sw_pi",
          sessionId: sid,
          target: { executor: EXECUTOR_IDS.pi },
        });
        expect(sw2.confirm.session.id).toBe(sid);
        expect(sw2.confirm.session.executor).toBeUndefined();
        const piAct = fx.activations[2];
        if (piAct?.kind !== "pi")
          return yield* Effect.die("Missing Pi activation.");
        expect(piAct.input.skipHistorySeed).toBe(true);
        const piCtx = openTurnContext(piAct.input.turnContext);
        yield* send("cmd_t4_pi", "Verify on Pi.");
        const t4 = yield* runNextTurn(piAct, piCtx, {
          costUsd: 0.02,
          text: "Pi verified goal.",
        });
        expect(t4.sentPrompt).toContain("<maia-goal");
        expect(t4.sentPrompt).toContain("switched codex-cli -> pi");
        expect(
          t4.sentPrompt.match(/Context handoff for Session/gu),
        ).toHaveLength(1);
        // Second turn on Pi receives neither prefix again.
        yield* send("cmd_t5_pi2", "Follow-up on Pi.");
        const t5 = yield* runNextTurn(piAct, piCtx, {
          costUsd: 0.03,
          text: "Pi follow-up done.",
        });
        expect(t5.sentPrompt).toBe("Follow-up on Pi.");

        // Switch 3: Pi -> Claude (in-place).
        const sw3 = yield* inPlaceSwitch(fx.services, {
          commandId: "cmd_sw_claude_back",
          sessionId: sid,
          target: {
            connectionId: fx.claudeConn,
            executor: EXECUTOR_IDS.claudeCode,
          },
        });
        expect(sw3.confirm.session.id).toBe(sid);
        expect(sw3.confirm.session.executor?.kind).toBe(
          EXECUTOR_IDS.claudeCode,
        );
        const claudeAct2 = fx.activations[3];
        if (claudeAct2?.kind !== "vendor")
          return yield* Effect.die("Missing second Claude activation.");
        expect(claudeAct2.input.request.kind).toBe("start");

        // Verify 3 immutable binding rows + preserved Goal state & DoD.
        const bindings = fx.rawDb
          .prepare(
            "SELECT sequence, executor FROM session_executor_bindings WHERE session_id = ? ORDER BY sequence",
          )
          .all(sid);
        expect(bindings).toEqual([
          { executor: EXECUTOR_IDS.claudeCode, sequence: 1 },
          { executor: EXECUTOR_IDS.codex, sequence: 2 },
          { executor: EXECUTOR_IDS.claudeCode, sequence: 3 },
        ]);
        const goalAfter = yield* fx.database.readSessionGoal(sid);
        expect(goalAfter?.goal?.dod[0]).toMatchObject({
          done: {
            at: expect.any(String),
            by: actorId,
            evidence: "src/switch.ts committed",
          },
        });
        expect(goalAfter?.goal?.budget).toEqual({
          limit: 5,
          unit: "turns",
          used: 5,
        });
        // Verify clean per-generation cost deltas across Claude (0.12) -> Codex (0.05, +0.03).
        const costs = fx.rawDb
          .prepare(
            "SELECT reported_cost_usd AS costUsd FROM session_turns WHERE session_id = ? ORDER BY sequence",
          )
          .all(sid)
          .map((row) => Number(row.costUsd));
        expect(costs[0]).toBeCloseTo(0.12, 6);
        expect(costs[1]).toBeCloseTo(0.05, 6);
        expect(costs[2]).toBeCloseTo(0.03, 6);

        // Verify session.events.list paginates and decodes the entire cross-generation Claude -> Codex -> Pi -> Claude history cleanly!
        const page1 = yield* fx.database.listSessionEvents({
          afterSessionCursor: "0",
          limit: 32,
          sessionId: sid,
        });
        const page2 =
          page1.nextSessionCursor === undefined
            ? { items: [] }
            : yield* fx.database.listSessionEvents({
                afterSessionCursor: page1.nextSessionCursor,
                limit: 32,
                sessionId: sid,
              });
        const allItems = [...page1.items, ...page2.items];
        expect(allItems[0]?.eventType).toBe("session.created");
        const switchEvents = allItems.filter(
          (item) => item.eventType === "session.executor.switched",
        );
        expect(switchEvents).toHaveLength(3);
        expect(switchEvents.map((event) => event.payload)).toEqual([
          {
            from: {
              connectionId: fx.claudeConn,
              executor: EXECUTOR_IDS.claudeCode,
            },
            goalCarried: true,
            to: {
              connectionId: fx.codexConn,
              executor: EXECUTOR_IDS.codex,
            },
          },
          {
            from: {
              connectionId: fx.codexConn,
              executor: EXECUTOR_IDS.codex,
            },
            goalCarried: true,
            to: {
              executor: EXECUTOR_IDS.pi,
              model: "openai-codex/gpt-5.5",
            },
          },
          {
            from: {
              executor: EXECUTOR_IDS.pi,
              model: "openai-codex/gpt-5.5",
            },
            goalCarried: true,
            to: {
              connectionId: fx.claudeConn,
              executor: EXECUTOR_IDS.claudeCode,
            },
          },
        ]);
      }),
  );

  it.effect(
    "enforces pre-switch fence, preserves paused/budget/drift and queued turns on sync/async launch failure, replays commandId before mutable checks, marks Session stopped on teardown timeout, and advances stop_revision monotonically",
    () =>
      Effect.gen(function* () {
        let stopAllowed = true;
        let failLaunch: "async" | "sync" | false = false;
        const fx = yield* makeInPlaceFixture({
          failNextLaunch: () => failLaunch,
          stopResult: () => stopAllowed,
        });
        const sid = fx.sessionId;
        const target = {
          connectionId: fx.codexConn,
          executor: EXECUTOR_IDS.codex,
        };

        // 1. Refuse while a turn is running/dispatching.
        const { session: s0 } = yield* fx.database.showSession(sid);
        const sent = yield* sendTurnRequest(
          fx.services,
          {
            method: "turn.send",
            parameters: {
              commandId: "cmd_active_turn",
              expectedRevision: s0.revision,
              input: { text: "In flight.", type: "text" },
              sessionId: sid,
            },
          },
          actorId,
        );
        const act0 = fx.activations[0];
        if (!act0) return yield* Effect.die("Activation expected.");
        const claimed = yield* act0.input.turns.claimNext();
        expect(claimed?.id).toBe(sent.turn.id);
        const busyRefusal = yield* Effect.flip(
          executeSessionRequest(fx.services, {
            method: "session.switch.preview",
            parameters: {
              commandId: "cmd_busy_sw",
              mode: "in-place",
              sessionId: sid,
              target,
            },
          }),
        );
        expect(busyRefusal.code).toBe("storage_conflict");
        yield* act0.input.turns.onStarted({
          runtimeTurnId: "rt_busy",
          turnId: sent.turn.id,
        });
        yield* act0.input.turns.onCompleted({
          responseText: "Done.",
          turnId: sent.turn.id,
        });

        // 2. Refuse queued /goal command.
        const { session: s1 } = yield* fx.database.showSession(sid);
        const badTurn = yield* sendTurnRequest(
          fx.services,
          {
            method: "turn.send",
            parameters: {
              commandId: "cmd_bad_goal_q",
              expectedRevision: s1.revision,
              input: { text: "/goal clear", type: "text" },
              sessionId: sid,
            },
          },
          actorId,
        );
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.preview",
              parameters: {
                commandId: "cmd_q_goal",
                mode: "in-place",
                sessionId: sid,
                target,
              },
            }),
          )).code,
        ).toBe("storage_conflict");
        fx.rawDb
          .prepare("DELETE FROM session_turns WHERE turn_id = ?")
          .run(badTurn.turn.id);

        // 3. Set a paused + open-drift Goal and verify teardown timeout is retryable without mutating revision.
        yield* fx.database.executeGoalRequest(actorId, {
          method: "goal.set",
          parameters: {
            budget: { limit: 1, unit: "turns" },
            commandId: "cmd_g_fence",
            sessionId: sid,
            text: "Paused goal.",
          },
        });
        fx.rawDb
          .prepare(
            "UPDATE session_goals SET state = 'paused', paused_by = 'cmd_pause_1', budget_used = 1 WHERE session_id = ?",
          )
          .run(sid);
        fx.rawDb
          .prepare(
            `INSERT INTO session_drift_states(session_id, kind, rule, holder_id, raised_at)
             VALUES (?, 'drift', 'D1', ?, ?)`,
          )
          .run(sid, sid, sessionTestRecordedAt);

        // Queue an ordinary turn before the switch so we verify it survives BOTH async and sync launch failures!
        const { session: beforeQueue } = yield* fx.database.showSession(sid);
        const preservedTurn = yield* sendTurnRequest(
          fx.services,
          {
            method: "turn.send",
            parameters: {
              commandId: "cmd_preserved_q",
              expectedRevision: beforeQueue.revision,
              input: {
                text: "Queued before switch launch failure.",
                type: "text",
              },
              sessionId: sid,
            },
          },
          actorId,
        );
        const minted = yield* executeSessionRequest(fx.services, {
          method: "session.switch.preview",
          parameters: {
            commandId: "cmd_sw_fence",
            mode: "in-place",
            sessionId: sid,
            target,
          },
        });
        if (minted.method !== "session.switch.preview")
          return yield* Effect.die("Preview expected.");
        const confirmParameters = {
          commandId: minted.commandId,
          expectedRevision: minted.expectedRevision,
          inputDigest: minted.inputDigest,
          mode: "in-place" as const,
          proof: minted.proof,
          sessionId: minted.sessionId,
          target: minted.target,
          validUntil: minted.validUntil,
        };

        // Teardown timeout -> retryable saturated, Session marked stopped (no zombie running/ready even when slow teardown finishes asynchronously!).
        stopAllowed = false;
        const timedOut = yield* Effect.flip(
          executeSessionRequest(fx.services, {
            method: "session.switch.confirm",
            parameters: confirmParameters,
          }),
        );
        expect(timedOut).toMatchObject({ code: "saturated", retryable: true });
        expect((yield* fx.database.showSession(sid)).session.state).toBe(
          "stopped",
        );
        expect(
          fx.rawDb
            .prepare(
              "SELECT status FROM session_runtime_activations WHERE session_id = ?",
            )
            .get(sid),
        ).toEqual({ status: "stopped" });
        const timeoutEvents = yield* fx.database.listSessionEvents({
          afterSessionCursor: "0",
          limit: 32,
          sessionId: sid,
        });
        expect(timeoutEvents.items.at(-1)?.eventType).toBe("session.stopped");
        // Simulate the slow runtime finishing its shutdown after the 3 s teardown deadline: stale exit callback changes nothing and queued turn survives.
        yield* act0.input.onFailed("runtime_exited");
        expect((yield* fx.database.showSession(sid)).session.state).toBe(
          "stopped",
        );
        expect(
          fx.rawDb
            .prepare("SELECT state FROM session_turns WHERE turn_id = ?")
            .get(preservedTurn.turn.id),
        ).toEqual({ state: "queued" });
        const stopRevAfterTimeout = BigInt(
          String(
            fx.rawDb
              .prepare(
                "SELECT CAST(COALESCE(stop_revision, 0) AS TEXT) AS v FROM sessions WHERE session_id = ?",
              )
              .get(sid)?.v,
          ),
        );

        // Retry with a fresh preview at the stopped revision once teardown finished, with ASYNC post-commit launch failure -> rests in failed with Goal, queued turn & pending handoff intact!
        stopAllowed = true;
        failLaunch = "async";
        const retryPreview = yield* executeSessionRequest(fx.services, {
          method: "session.switch.preview",
          parameters: {
            commandId: "cmd_sw_fence",
            mode: "in-place",
            sessionId: sid,
            target,
          },
        });
        if (retryPreview.method !== "session.switch.preview")
          return yield* Effect.die("Retry preview expected.");
        const retryConfirmParameters = {
          commandId: retryPreview.commandId,
          expectedRevision: retryPreview.expectedRevision,
          inputDigest: retryPreview.inputDigest,
          mode: "in-place" as const,
          proof: retryPreview.proof,
          sessionId: retryPreview.sessionId,
          target: retryPreview.target,
          validUntil: retryPreview.validUntil,
        };
        const committed = yield* executeSessionRequest(fx.services, {
          method: "session.switch.confirm",
          parameters: retryConfirmParameters,
        });
        expect(committed.method).toBe("session.switch.confirm");
        expect((yield* fx.database.showSession(sid)).session.state).toBe(
          "failed",
        );
        expect(
          fx.rawDb
            .prepare("SELECT state FROM session_turns WHERE turn_id = ?")
            .get(preservedTurn.turn.id),
        ).toEqual({ state: "queued" });

        // Goal pause lock, budget state and drift state survive switch intact.
        const goalRow = fx.rawDb
          .prepare(
            "SELECT state, paused_by AS pausedBy, budget_used AS budgetUsed, budget_limit AS budgetLimit FROM session_goals WHERE session_id = ?",
          )
          .get(sid);
        expect(goalRow).toEqual({
          budgetLimit: 1,
          budgetUsed: 1,
          pausedBy: "cmd_pause_1",
          state: "paused",
        });
        expect(
          fx.rawDb
            .prepare(
              "SELECT kind, rule FROM session_drift_states WHERE session_id = ?",
            )
            .get(sid),
        ).toEqual({ kind: "drift", rule: "D1" });

        // 4. commandId replay succeeds BEFORE mutable-state checks even after revision moved and preview expired!
        yield* TestClock.adjust("5 minutes");
        const replayed = yield* executeSessionRequest(fx.services, {
          method: "session.switch.confirm",
          parameters: retryConfirmParameters,
        });
        expect(replayed).toMatchObject({
          delivery: "duplicate",
          method: "session.switch.confirm",
          mode: "in-place",
        });

        // 4b. SYNC post-commit launch failure (compensating switch back to Claude): returns committed receipt without throwing, keeps queued turn & handoff intact!
        failLaunch = "sync";
        const syncPreview = yield* executeSessionRequest(fx.services, {
          method: "session.switch.preview",
          parameters: {
            commandId: "cmd_sw_sync_fail",
            mode: "in-place",
            sessionId: sid,
            target: {
              connectionId: fx.claudeConn,
              executor: EXECUTOR_IDS.claudeCode,
            },
          },
        });
        if (syncPreview.method !== "session.switch.preview")
          return yield* Effect.die("Preview expected.");
        const syncCommitted = yield* executeSessionRequest(fx.services, {
          method: "session.switch.confirm",
          parameters: {
            commandId: syncPreview.commandId,
            expectedRevision: syncPreview.expectedRevision,
            inputDigest: syncPreview.inputDigest,
            mode: "in-place",
            proof: syncPreview.proof,
            sessionId: syncPreview.sessionId,
            target: syncPreview.target,
            validUntil: syncPreview.validUntil,
          },
        });
        expect(syncCommitted).toMatchObject({
          delivery: "new",
          method: "session.switch.confirm",
          mode: "in-place",
          receipt: { state: "succeeded" },
          session: { state: "failed" },
        });
        expect(
          fx.rawDb
            .prepare("SELECT state FROM session_turns WHERE turn_id = ?")
            .get(preservedTurn.turn.id),
        ).toEqual({ state: "queued" });

        // 5. Resume after failed launch succeeds, delivers the preserved queued turn with switch handoff, and lost-ack leaves pending handoff unconsumed until turn.started!
        failLaunch = false;
        const { session: failedSession } = yield* fx.database.showSession(sid);
        yield* executeSessionRequest(fx.services, {
          method: "session.resume",
          parameters: {
            commandId: "cmd_resume_after_fail",
            expectedRevision: failedSession.revision,
            sessionId: sid,
          },
        });
        const resumedAct = fx.activations.at(-1);
        if (!resumedAct)
          return yield* Effect.die("Resumed activation expected.");
        // Unpause & lift budget so we can claim the preserved queued turn and verify lost-ack handoff recovery.
        fx.rawDb
          .prepare(
            "UPDATE session_goals SET state = 'active', paused_by = NULL, budget_limit = 5 WHERE session_id = ?",
          )
          .run(sid);
        // Claim WITHOUT calling onStarted -> handoff remains pending.
        const firstClaim = yield* resumedAct.input.turns.claimNext();
        expect(firstClaim?.id).toBe(preservedTurn.turn.id);
        expect(firstClaim?.input.text).toContain(
          "switched codex-cli -> claude-code",
        );
        const stillPending = yield* fx.database.readSessionRestartHandoff({
          isDeclaredCommand: () => false,
          sessionId: sid,
        });
        expect(stillPending?.switched).toEqual({
          from: { executor: EXECUTOR_IDS.codex },
          to: { executor: EXECUTOR_IDS.claudeCode },
        });
        // Durable turn.started consumes the pending handoff.
        yield* resumedAct.input.turns.onStarted({
          runtimeTurnId: "rt_ack",
          turnId: firstClaim?.id ?? "",
        });
        const consumed = yield* fx.database.readSessionRestartHandoff({
          isDeclaredCommand: () => false,
          sessionId: sid,
        });
        expect(consumed).toBeUndefined();

        // 6. Later session.stop after repeated switch fences advances stop_revision strictly monotonically!
        const { session: beforeStop } = yield* fx.database.showSession(sid);
        yield* executeSessionRequest(fx.services, {
          method: "session.stop",
          parameters: {
            commandId: "cmd_stop_after_fence",
            expectedRevision: beforeStop.revision,
            sessionId: sid,
          },
        });
        const stopRevAfterStop = BigInt(
          String(
            fx.rawDb
              .prepare(
                "SELECT CAST(COALESCE(stop_revision, 0) AS TEXT) AS v FROM sessions WHERE session_id = ?",
              )
              .get(sid)?.v,
          ),
        );
        expect(stopRevAfterStop > stopRevAfterTimeout).toBe(true);
      }),
  );

  it.effect(
    "refuses stale expectedRevision, pending approval, queued attachment on unsupported target, bound Agent to Pi, and read-only ACP on worktree",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture({ readOnlyAcp: true });
        const sid = fx.sessionId;
        const codexTarget = {
          connectionId: fx.codexConn,
          executor: EXECUTOR_IDS.codex,
        };

        // 1. Stale expectedRevision fails with storage_conflict.
        const minted = yield* executeSessionRequest(fx.services, {
          method: "session.switch.preview",
          parameters: {
            commandId: "cmd_stale_sw",
            mode: "in-place",
            sessionId: sid,
            target: codexTarget,
          },
        });
        if (minted.method !== "session.switch.preview")
          return yield* Effect.die("Preview expected.");
        yield* executeSessionRequest(fx.services, {
          method: "session.rename",
          parameters: {
            commandId: "cmd_rename_bump",
            expectedRevision: minted.expectedRevision,
            sessionId: sid,
            title: "Moved revision",
          },
        });
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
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
            }),
          )).code,
        ).toBe("storage_conflict");

        // 2. Refuse queued turn with attachment when target lacks attachments.
        const { session: s1 } = yield* fx.database.showSession(sid);
        const attTurn = yield* sendTurnRequest(
          fx.services,
          {
            method: "turn.send",
            parameters: {
              commandId: "cmd_att",
              expectedRevision: s1.revision,
              input: { text: "Check image", type: "text" },
              sessionId: sid,
            },
          },
          actorId,
        );
        fx.rawDb
          .prepare(
            `INSERT INTO session_turn_attachments(turn_id, ordinal, session_id, name, media_type, byte_length, sha256, content)
             VALUES (?, 0, ?, 'att.png', 'image/png', 10, ?, ?)`,
          )
          .run(attTurn.turn.id, sid, "a".repeat(64), Buffer.from("0123456789"));
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.preview",
              parameters: {
                commandId: "cmd_att_refuse",
                mode: "in-place",
                sessionId: sid,
                target: codexTarget,
              },
            }),
          )).code,
        ).toBe("command_not_implemented");
        fx.rawDb
          .prepare("DELETE FROM session_turn_attachments WHERE turn_id = ?")
          .run(attTurn.turn.id);
        fx.rawDb
          .prepare("DELETE FROM session_turns WHERE turn_id = ?")
          .run(attTurn.turn.id);

        // 3. Refuse invalid Pi model override at preview (before SQLite CHECK constraint).
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.preview",
              parameters: {
                commandId: "cmd_pi_bad_model",
                mode: "in-place",
                sessionId: sid,
                target: { executor: EXECUTOR_IDS.pi, model: "bad@model" },
              },
            }),
          )).code,
        ).toBe("configuration_invalid");

        // 4. Refuse non-writing ACP target on coding/worktree Session.
        fx.rawDb
          .prepare(
            `INSERT INTO session_worktrees(session_id, source_workspace_id, base_ref, base_revision, branch, copied_paths_json, setup_state, state, created_at, updated_at)
             VALUES (?, 'workspace_01', 'main', '0123456789012345678901234567890123456789', 'maia/test', '[]', 'none', 'active', ?, ?)`,
          )
          .run(sid, sessionTestRecordedAt, sessionTestRecordedAt);
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.preview",
              parameters: {
                commandId: "cmd_acp_ro",
                mode: "in-place",
                sessionId: sid,
                target: codexTarget,
              },
            }),
          )).code,
        ).toBe("command_not_implemented");

        // 5. Preserve unstarted stopped Session state (never reset stopped -> idle) and enforce requireResumeSlot on stopped child Session.
        const stoppedCreate = yield* executeSessionRequest(fx.services, {
          method: "session.create",
          parameters: {
            commandId: "cmd_create_unstarted",
            connectionId: fx.claudeConn,
            executor: EXECUTOR_IDS.claudeCode,
            expectedRevision: "0",
            workspaceId: "workspace_01",
          },
        });
        if (stoppedCreate.method !== "session.create")
          return yield* Effect.die("Create expected.");
        const unstartedId = stoppedCreate.session.id;
        fx.rawDb
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(unstartedId);
        const unstartedPreview = yield* executeSessionRequest(fx.services, {
          method: "session.switch.preview",
          parameters: {
            commandId: "cmd_sw_unstarted",
            mode: "in-place",
            sessionId: unstartedId,
            target: { executor: EXECUTOR_IDS.pi },
          },
        });
        if (unstartedPreview.method !== "session.switch.preview")
          return yield* Effect.die("Preview expected.");
        const unstartedOut = yield* executeSessionRequest(fx.services, {
          method: "session.switch.confirm",
          parameters: {
            commandId: unstartedPreview.commandId,
            expectedRevision: unstartedPreview.expectedRevision,
            inputDigest: unstartedPreview.inputDigest,
            mode: "in-place",
            proof: unstartedPreview.proof,
            sessionId: unstartedPreview.sessionId,
            target: unstartedPreview.target,
            validUntil: unstartedPreview.validUntil,
          },
        });
        expect(unstartedOut).toMatchObject({
          method: "session.switch.confirm",
          session: { state: "stopped" },
        });

        // Stopped child Session whose parent is non-local fails closed in requireResumeSlot when switching to starting.
        fx.rawDb
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(sid);
        fx.rawDb
          .prepare(
            "UPDATE session_runtime_activations SET status = 'stopped' WHERE session_id = ?",
          )
          .run(sid);
        fx.rawDb
          .prepare(
            "INSERT INTO session_delegations(child_session_id, parent_session_id, bound_host_authority, created_at) VALUES (?, 'session_remote_parent', 0, ?)",
          )
          .run(sid, sessionTestRecordedAt);
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.preview",
              parameters: {
                commandId: "cmd_child_resume_slot",
                mode: "in-place",
                sessionId: sid,
                target: { executor: EXECUTOR_IDS.pi },
              },
            }),
          )).code,
        ).toBe("storage_conflict");
      }),
  );
});
