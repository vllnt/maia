import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";
import { nodeDatabaseInternals } from "../../storage/database/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import {
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database.js";
import {
  steerUnsupported,
  testExecutorRegistry,
} from "../../testing/executor-registry.js";
import type { HostPlacement } from "../admission/index.js";
import { sessionStartRequestDigest } from "../storage/record/index.js";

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
const idleHost: HostPlacement = {
  facts: { diskFreePercent: 50, loadPerCpu: 0.2, memoryAvailablePercent: 60 },
};

/** One Node with a database, a registry of both vendor executors and a host reading. */
const fixture = (
  options: {
    readonly activeLimit?: number;
    readonly host?: HostPlacement;
    readonly runtimes?: Readonly<Record<string, ExecutorRuntimeService>>;
  } = {},
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(startedAt);
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "maia-placement-"))),
      (path) =>
        Effect.promise(() => rm(path, { force: true, recursive: true })),
    );
    const databasePath = join(root, "maia.sqlite");
    const seeded = new DatabaseSync(databasePath);
    configureDatabase(seeded);
    applyMigrations(seeded, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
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
      hostPlacement: Effect.succeed(options.host ?? idleHost),
      inspector,
      runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
    };
    const account = Effect.fn("account")(function* (
      name: string,
      usage?: "signed-in" | "signed-out",
    ) {
      const created = yield* database.executeConnectionRequest(actorId, {
        method: "connection.create",
        parameters: {
          commandId: `command_${name}`,
          configRootKind: "maia-managed",
          executor: EXECUTOR_IDS.codex,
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
    const create = (commandId: string) =>
      executeSessionRequest(services, {
        method: "session.create",
        parameters: {
          commandId,
          executor: EXECUTOR_IDS.codex,
          expectedRevision: "0",
          workspaceId: "workspace_01",
        },
      });
    /** Changes the Node's database has committed that this observer did not make. */
    const dataVersion = () => observer.prepare("PRAGMA data_version").get();
    return { account, create, dataVersion, place, services };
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
          host: { ...idleHost.facts, observedAt: "2026-11-19T10:00:00.000Z" },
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
    const created = yield* node.create("command_one");
    if (created.method !== "session.create")
      return yield* Effect.die("A create result was expected.");
    const parameters = {
      commandId: "command_one_start",
      expectedRevision: created.session.revision,
      sessionId: created.session.id,
    };
    yield* node.services.database.startSession({
      actorId,
      parameters,
      requestDigest: sessionStartRequestDigest(parameters),
    });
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
  "refuses for the host or the executor before the accounts, in the words a create gives",
  () =>
    Effect.gen(function* () {
      const busy = yield* fixture({
        host: {
          refusal: "Host memory headroom refused: measured 4 % available.",
        },
      });
      yield* busy.account("team-a", "signed-in");
      expect(yield* busy.place(EXECUTOR_IDS.codex)).toMatchObject({
        capacity: {},
        ready: false,
        reason: "Host memory headroom refused: measured 4 % available.",
      });
      expect(
        (yield* busy.place(EXECUTOR_IDS.codex)).capacity,
      ).not.toHaveProperty("host");

      const broken = yield* fixture({
        runtimes: {
          [EXECUTOR_IDS.claudeCode]: unusable,
          [EXECUTOR_IDS.codex]: runtime,
        },
      });
      yield* broken.account("team-b", "signed-in");
      expect(yield* broken.place(EXECUTOR_IDS.claudeCode)).toMatchObject({
        executor: { registered: true },
        ready: false,
        reason: "The claude-code tool is not installed.",
      });
      expect(yield* broken.place("pi")).toMatchObject({
        executor: { accounts: 0, id: "pi", registered: false },
        login: "unknown",
        ready: false,
        reason: "The pi executor is not registered on this node.",
      });
    }),
);
