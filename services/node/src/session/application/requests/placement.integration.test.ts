import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  EXECUTOR_IDS,
  type SessionPlacementShowResult,
} from "@maiaos/protocol";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { defaultHeadroomConfig } from "../../../configuration/index.js";
import type { ExecutorRuntimeService } from "../../../harness/conversation/index.js";
import { executeHoldRequest } from "../../../hold/index.js";
import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
  toProtocolError,
} from "../../../runtime/errors/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../../settings/index.js";
import { nodeDatabaseInternals } from "../../../storage/database/index.js";
import { LATEST_SCHEMA_VERSION } from "../../../storage/schema/index.js";
import { grantConnectionToProject } from "../../../testing/access/index.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import {
  steerUnsupported,
  testExecutorRegistry,
} from "../../../testing/fake-runtimes/index.js";
import {
  HostCapacity,
  type HostCapacityFacts,
  HostCapacityUnavailable,
  makeHeadroom,
} from "../../admission/index.js";
import { readPlacement } from "../../storage/index.js";
import { sessionStartRequestDigest } from "../../storage/record/index.js";

import { executeSessionRequest } from "./requests.js";

const actorId = "actor_local_user";
const projectId = "project_01";
const startedAt = Date.parse("2026-11-19T10:00:00.000Z");
const checkedAt = "2026-11-19T09:59:00.000Z";

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A placement never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};
const unusable: ExecutorRuntimeService = {
  ...runtime,
  requireUsable: () =>
    Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The claude-code tool is not installed.",
      ),
    ),
};
const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("unexpected inspection"),
  revalidate: () => Effect.die("unexpected revalidation"),
});
const idle: HostCapacityFacts = {
  diskFreePercent: 50,
  loadPerCpu: 0.2,
  memoryAvailablePercent: 60,
};

type Capacity = Effect.Effect<HostCapacityFacts, HostCapacityUnavailable>;

/** One Node with a database, a registry of both vendor executors and a host reading. */
const fixture = (
  options: {
    readonly activeLimit?: number;
    /** The host's reading: the Node's own gate refuses a create on it and its peek answers the read. */
    readonly capacity?: Capacity;
    readonly runtimes?: Readonly<Record<string, ExecutorRuntimeService>>;
  } = {},
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(startedAt);
    const checks = yield* makeHeadroom(
      defaultHeadroomConfig,
      Layer.succeed(HostCapacity, {
        read: options.capacity ?? Effect.succeed(idle),
      }),
      () => Effect.void,
    );
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "maia-placement-"))),
      (path) =>
        Effect.promise(() => rm(path, { force: true, recursive: true })),
    );
    const databasePath = join(root, "maia.sqlite");
    const seeded = makeMigratedTestDatabaseFile(
      databasePath,
      sessionTestRecordedAt,
    );
    seedSessionTestWorkspace(seeded, {
      projectId,
      revision: 2n,
      workspaceId: "workspace_01",
    });
    seedSessionTestPrimaryCheckout(seeded, {
      path: "/repositories/placement",
      workspaceId: "workspace_01",
    });
    seeded.close();
    const database = yield* Effect.acquireRelease(
      nodeDatabaseInternals
        .acquireAtVersion(
          {
            connectionDescriptorPath: join(root, "connection.json"),
            credentialPath: join(root, "auth.token"),
            databasePath,
            endpointAddress: join(root, "node.sock"),
            lockPath: join(root, "instance.lock"),
            observabilityPath: join(root, "events.ndjson"),
            profile: "test",
            runtimeDirectory: root,
            stateDirectory: root,
            transport: "unix",
          },
          LATEST_SCHEMA_VERSION,
        )
        .pipe(
          Effect.provideService(CurrentNodeSettings, {
            ...defaultNodeSettings,
            ...(options.activeLimit === undefined
              ? {}
              : { maxActiveSessions: options.activeLimit }),
          }),
        ),
      (resource) => resource.release.pipe(Effect.orDie),
    );
    const observer = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(databasePath, { readOnly: true })),
      (connection) =>
        Effect.sync(() => {
          connection.close();
        }),
    );
    const services = {
      adoptionGuard: () => Effect.void,
      database,
      executors: testExecutorRegistry(
        options.runtimes ?? {
          [EXECUTOR_IDS.claudeCode]: runtime,
          [EXECUTOR_IDS.codex]: runtime,
        },
      ),
      headroom: checks.session,
      hostPlacement: checks.peek,
      inspector,
      runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
    };
    const account = Effect.fn("account")(function* (
      name: string,
      usage?: "signed-in" | "signed-out",
      slots = 4,
    ) {
      const created = yield* database.executeConnectionRequest(actorId, {
        method: "connection.create",
        parameters: {
          commandId: `command_${name}`,
          configRootKind: "maia-managed",
          executor: EXECUTOR_IDS.codex,
          maxConcurrentSessions: slots,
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
      if (usage !== undefined)
        yield* database.recordConnectionUsage(
          connectionId,
          usage === "signed-in"
            ? { checkedAt, windows: [] }
            : { checkedAt, unavailable: { reason: "signed_out" }, windows: [] },
        );
      return connectionId;
    });
    const place = Effect.fn("place")(function* (executor: string) {
      const result = yield* executeSessionRequest(services, {
        method: "session.placement.show",
        parameters: { executor },
      });
      if (result.method !== "session.placement.show")
        return yield* Effect.die("A placement was expected.");
      return result;
    });
    const create = (commandId: string, executor: string = EXECUTOR_IDS.codex) =>
      executeSessionRequest(services, {
        method: "session.create",
        parameters: {
          commandId,
          executor,
          expectedRevision: "0",
          workspaceId: "workspace_01",
        },
      });
    /** Creates a Session and starts it, so it holds a slot of the Node and of its account. */
    const run = Effect.fn("run")(function* (commandId: string) {
      const created = yield* create(commandId);
      if (created.method !== "session.create")
        return yield* Effect.die("A create result was expected.");
      const parameters = {
        commandId: `${commandId}_start`,
        expectedRevision: created.session.revision,
        sessionId: created.session.id,
      };
      return yield* database.startSession({
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      });
    });
    /** Holds an account, so no new Session may bind it. */
    const hold = Effect.fn("hold")(function* (connectionId: string) {
      const holds = { database, endSessionRuntime: () => Effect.succeed(true) };
      const preview = yield* executeHoldRequest(holds, {
        method: "hold.place.preview",
        parameters: {
          commandId: "command_hold",
          reason: "Incident drill",
          running: "keep",
          targets: [{ id: connectionId, kind: "connection" }],
        },
      });
      if (preview.method !== "hold.place.preview")
        return yield* Effect.die("A hold preview was expected.");
      const { commandId, inputDigest, proof, reason, running, targets } =
        preview;
      return yield* executeHoldRequest(holds, {
        method: "hold.place.confirm",
        parameters: { commandId, inputDigest, proof, reason, running, targets },
      });
    });
    /** Changes the Node's database has committed that this observer did not make. */
    const dataVersion = () => observer.prepare("PRAGMA data_version").get();
    /** The ledger's answer under another active limit, as after a restart with a lower one. */
    const ledgerUnder = (maximumActiveSessions: number) =>
      readPlacement(observer, {
        executor: EXECUTOR_IDS.codex,
        maximumActiveSessions,
        recordedAt: checkedAt,
      });
    return {
      account,
      create,
      dataVersion,
      hold,
      ledgerUnder,
      place,
      run,
      services,
    };
  });

it.effect(
  "a Node with the executor logged in is ready, and one without it is refused with the reason a create gives",
  () =>
    Effect.gen(function* () {
      const node = yield* fixture();
      yield* node.account("team-a", "signed-in");
      expect(yield* node.place(EXECUTOR_IDS.codex)).toEqual({
        capacity: {
          activeSessions: 0,
          host: { ...idle, observedAt: "2026-11-19T10:00:00.000Z" },
          maximumActiveSessions: 8,
        },
        executor: { accounts: 1, id: EXECUTOR_IDS.codex, registered: true },
        login: "signed-in",
        method: "session.placement.show",
        ready: true,
      });

      const loggedOut = yield* fixture();
      yield* loggedOut.account("team-b", "signed-out");
      const placement = yield* loggedOut.place(EXECUTOR_IDS.codex);
      expect(placement).toMatchObject({
        executor: { accounts: 0, registered: true },
        login: "signed-out",
        ready: false,
      });
      const refusal = yield* Effect.flip(loggedOut.create("command_refused"));
      expect(refusal).toMatchObject({ code: "configuration_invalid" });
      expect(placement.reason).toBe(refusal.message);
      expect(refusal.message).toContain("disabled or signed out");
    }),
);

it.effect("reads and writes nothing, whether the Node is ready or not", () =>
  Effect.gen(function* () {
    const node = yield* fixture({ activeLimit: 1 });
    yield* node.account("team-a", "signed-in");
    const before = node.dataVersion();
    const ready = yield* node.place(EXECUTOR_IDS.codex);
    const missing = yield* node.place(EXECUTOR_IDS.claudeCode);
    expect([ready.ready, missing.ready]).toEqual([true, false]);
    expect(node.dataVersion()).toEqual(before);
    expect(yield* node.services.database.listSessions({})).toMatchObject({
      items: [],
    });
  }),
);

it.effect("counts the Sessions a Node runs against its own limit", () =>
  Effect.gen(function* () {
    const node = yield* fixture({ activeLimit: 1 });
    yield* node.account("team-a", "signed-in");
    yield* node.run("command_one");
    const full = yield* node.place(EXECUTOR_IDS.codex);
    expect(full).toMatchObject({
      capacity: { activeSessions: 1, maximumActiveSessions: 1 },
      login: "signed-in",
      ready: false,
      reason: "The active session capacity is exhausted.",
    });
  }),
);

it.effect(
  "names the Sessions a Node runs as measured and its limit as required when the limit sits under them",
  () =>
    Effect.gen(function* () {
      const node = yield* fixture();
      yield* node.account("team-a", "signed-in");
      yield* node.run("command_one");
      yield* node.run("command_two");
      expect(node.ledgerUnder(3).refusal).toBeUndefined();
      expect(node.ledgerUnder(1).refusal?.limit).toEqual({
        measured: 2,
        required: 1,
      });
    }),
);

type TestNode = Effect.Success<ReturnType<typeof fixture>>;

/** One state in which the Node refuses a new Session, and the limit its read names. */
type RefusedState = {
  /** Puts the Node in the state; one signed-in account by default. */
  readonly arrange?: (node: TestNode) => Effect.Effect<unknown, unknown>;
  readonly executor?: string;
  readonly node?: Parameters<typeof fixture>[0];
  readonly refusal: NonNullable<SessionPlacementShowResult["refusal"]>;
  /** What the Node refuses in that state; a create of the executor by default. */
  readonly refused?: (node: TestNode) => Effect.Effect<unknown, unknown>;
  /** The read has no Project, so its sentence names the Node where the create's names the grant. */
  readonly sentence?: "differs";
  readonly state: string;
};

const hostShort = (facts: Partial<HostCapacityFacts>) => ({
  capacity: Effect.succeed({ ...idle, ...facts }),
});
const host = (
  resource: "cpu" | "disk" | "memory",
  figures?: { readonly measured: number; readonly required: number },
) => ({ code: "saturated", resource, saturation: "host" as const, ...figures });

const refusedStates: readonly RefusedState[] = [
  {
    node: hostShort({ loadPerCpu: 3 }),
    refusal: host("cpu", { measured: 3, required: 1 }),
    state: "host cpu",
  },
  {
    node: hostShort({ diskFreePercent: 8 }),
    refusal: host("disk", { measured: 8, required: 10 }),
    state: "host disk",
  },
  {
    node: hostShort({ memoryAvailablePercent: 4 }),
    refusal: host("memory", { measured: 4, required: 10 }),
    state: "host memory",
  },
  {
    node: {
      capacity: Effect.fail(new HostCapacityUnavailable({ resource: "disk" })),
    },
    refusal: host("disk"),
    state: "host unreadable",
  },
  {
    node: hostShort({ loadPerCpu: Number.NaN }),
    refusal: host("cpu"),
    state: "host reading not a number",
  },
  {
    arrange: () => Effect.void,
    node: hostShort({ diskFreePercent: 8 }),
    refusal: host("disk", { measured: 8, required: 10 }),
    state: "host disk and no account: the host refuses first",
  },
  {
    arrange: (node) =>
      node
        .account("team-a", "signed-in")
        .pipe(Effect.andThen(node.run("command_one"))),
    node: { activeLimit: 1 },
    refusal: { code: "saturated", measured: 1, required: 1 },
    refused: (node) => node.run("command_two"),
    state: "Session cap",
  },
  {
    executor: "pi",
    refusal: { code: "command_not_implemented" },
    state: "executor not registered",
  },
  {
    executor: EXECUTOR_IDS.claudeCode,
    node: {
      runtimes: {
        [EXECUTOR_IDS.claudeCode]: unusable,
        [EXECUTOR_IDS.codex]: runtime,
      },
    },
    refusal: { code: "configuration_invalid" },
    state: "tool unusable",
  },
  {
    executor: "pi",
    node: { runtimes: { [EXECUTOR_IDS.codex]: runtime, pi: runtime } },
    refusal: { code: "configuration_invalid" },
    state: "executor without vendor accounts",
  },
  {
    arrange: () => Effect.void,
    refusal: { code: "resource_not_found" },
    sentence: "differs",
    state: "no account",
  },
  {
    arrange: (node) => node.account("team-a", "signed-out"),
    refusal: { code: "configuration_invalid" },
    state: "signed out",
  },
  {
    arrange: (node) =>
      node
        .account("team-a", "signed-in", 1)
        .pipe(Effect.andThen(node.run("command_one"))),
    refusal: { code: "saturated", saturation: "account" },
    state: "account full",
  },
  {
    arrange: (node) =>
      node.account("team-a", "signed-in").pipe(Effect.flatMap(node.hold)),
    refusal: { code: "held" },
    state: "account held",
  },
];

refusedStates.forEach((row) => {
  const executor = row.executor ?? EXECUTOR_IDS.codex;
  it.effect(
    `names the limit as fields, as the refusal a create gets: ${row.state}`,
    () =>
      Effect.gen(function* () {
        const node = yield* fixture(row.node);
        yield* row.arrange?.(node) ?? node.account("team-a", "signed-in");
        const placement = yield* node.place(executor);
        const error = yield* Effect.flip(
          row.refused?.(node) ?? node.create("command_refused", executor),
        );
        if (!(error instanceof NodeRuntimeError))
          return yield* Effect.die("A Node error was expected.");
        const {
          message,
          retryable: _retryable,
          ...named
        } = toProtocolError(error);
        expect(placement.ready).toBe(false);
        expect(placement.refusal).toEqual(row.refusal);
        const {
          measured: _measured,
          required: _required,
          ...limit
        } = row.refusal;
        expect(named).toEqual(limit);
        if (row.sentence === undefined) expect(placement.reason).toBe(message);
        else expect(placement.reason).not.toBe(message);
      }),
  );
});

it.effect(
  "withholds the host readings when one is not a number, and reads an unregistered executor",
  () =>
    Effect.gen(function* () {
      const node = yield* fixture(hostShort({ loadPerCpu: Number.NaN }));
      expect(
        (yield* node.place(EXECUTOR_IDS.codex)).capacity,
      ).not.toHaveProperty("host");
      const calm = yield* fixture();
      expect(yield* calm.place("pi")).toMatchObject({
        executor: { accounts: 0, id: "pi", registered: false },
        login: "unknown",
        ready: false,
        reason: "The pi executor is not registered on this node.",
      });
    }),
);
