import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import { makeMigratedTestDatabaseFile } from "../../../testing/database.js";
import {
  keptTerminalAdoption,
  keptTerminalRecord,
} from "../../../testing/kept-terminal.js";
import { makeNodeRuntimeError } from "../../errors/index.js";

import {
  hasAdoption,
  hasAuthorizedSpawn,
  hasIntegrationAuthorizationRevocation,
  hasPiRpcAuthorizationRevocation,
  type ManagedProcess,
  type PiRpcLaunchAuthorization,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  processResourceManagerAdopt,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerHealth,
  processResourceManagerRevokeIntegrationAuthorization,
  processResourceManagerRevokePiRpcAuthorization,
  type ProcessResourceManagerService,
  type ProcessResourceManagerWithAdoption,
  type ProcessResourceManagerWithAuthorizedSpawn,
  type ProcessResourceManagerWithIntegrationRevocation,
  type ProcessResourceManagerWithPiRpcRevocation,
} from "./contract/index.js";
import {
  applyCodexIntegrationAuthorization,
  applyIntegrationAuthorization,
  beginCodexIntegrationRevocation,
  createCodexIntegrationPlan,
  createIntegrationPlan,
  dispatchCodexIntegrationPermit,
  dispatchIntegrationPermit,
  issueCodexIntegrationPermit,
  issueIntegrationPermit,
  startCodexIntegrationPermit,
} from "./integration-authorization/index.js";
import { withCodexIntegrationAuthorization } from "./integration-authorization-manager.js";
import type {
  ProcessTreeContainmentCheck,
  ProcessTreeContainmentChecker,
} from "./tree/index.js";

const roots: string[] = [];

const fakeHealth = (): ProcessResourceManagerHealth => ({
  activeTrees: 0,
  admission: {
    availableTrees: 128,
    capacity: 128,
    queuedSpawns: 0,
    state: "available",
    usedTrees: 0,
  },
  capability: {
    hardLimitEnforcement: "unavailable",
    metricSampling: "host_sampled",
    mode: "macos_cooperative",
    observedPressureTermination: "disabled",
    releaseQualified: false,
    sourceCandidate: true,
  },
  cleanupUnknownTrees: 0,
  fencedTrees: 0,
  nextStep: "none",
  observations: {} as ProcessResourceManagerHealth["observations"],
  pressure: "healthy",
  supervision: { trackedTrees: 0, watcherFibers: 0 },
});

const fakeManaged = (): ManagedProcess =>
  ({ control: "process" }) as ManagedProcess;

const baseRequest = (): ProcessResourceLaunchRequest => ({
  arguments_: ["status"],
  environment: { ["LANG"]: "C" },
  executable: "/opt/maia/bin/codex",
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner: { commandId: "command_probe_01", kind: "codex-probe" },
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/tmp",
});

const piRequest = (): PiRpcLaunchAuthorization["launchRequest"] => ({
  ...baseRequest(),
  arguments_: ["/opt/pi/dist/cli.js", "--mode", "rpc"],
  executable: "/opt/node/bin/node",
  owner: {
    commandId: "command_pi_probe_01",
    kind: "pi-rpc-probe",
    sessionId: "session_pi_probe_01",
  },
  standardInput: "pipe",
});

const piAuthorization = (
  request: PiRpcLaunchAuthorization["launchRequest"],
): PiRpcLaunchAuthorization => ({
  artifact: {
    entryPath: "/opt/pi/dist/cli.js",
    entrySha256: "a".repeat(64),
    interpreterPath: "/opt/node/bin/node",
    interpreterSha256: "b".repeat(64),
    interpreterVersion: "24.22.1",
    packageClosureSha256: "c".repeat(64),
    packageName: "@earendil-works/pi-coding-agent",
    packageVersion: "0.84.2",
  },
  authorizationRevision: "pi_revision_1",
  fenceId: "fence_pi_probe_01",
  launchRequest: request,
  nativeSession: {
    activation: { kind: "fresh" },
    directory: "/tmp/pi/sessions",
    id: "session_pi_probe_01",
  },
  onLaunchFailed: () => Effect.void,
  onPreparedToStart: () => Effect.void,
  onTreeSettled: () => Effect.void,
  permitId: "permit_pi_probe_01",
  policy: {
    adapterVersion: "pi-rpc-v1",
    conversationPolicyRevision: "adr-009-pi-rpc-conversation-v1",
    vouchPolicyRevision: "adr-009-pi-rpc-vouch-v1",
  },
});

type AuthorizedCall = {
  readonly authorization?: ProcessLaunchAuthorization;
  readonly request: ProcessResourceLaunchRequest;
};

const darwinTree = {
  kind: "darwin_process_group",
  processGroupId: 4242,
} as const;

const linuxTree = {
  kind: "linux_cgroup_parent",
  path: "/user.slice/user-1000.slice/maia.service",
} as const;

/** Answers each check with the next scripted result, then repeats the last. */
const scriptedChecks = (
  results: readonly ProcessTreeContainmentCheck[],
): Effect.Effect<{
  readonly checked: Ref.Ref<readonly unknown[]>;
  readonly checker: ProcessTreeContainmentChecker;
}> =>
  Effect.gen(function* () {
    const remaining = yield* Ref.make(results);
    const checked = yield* Ref.make<readonly unknown[]>([]);
    const checker: ProcessTreeContainmentChecker = (containment) =>
      Ref.update(checked, (current) => [...current, containment]).pipe(
        Effect.andThen(
          Ref.modify(remaining, (current) => [
            current[0] ?? "unknown",
            current.length > 1 ? current.slice(1) : current,
          ]),
        ),
      );
    return { checked, checker };
  });

const createWrappedManager = Effect.fn("CodexAuthManagerTest.wrap")(function* (
  databasePath: string,
  checkContainment?: ProcessTreeContainmentChecker,
) {
  const authorizedCalls = yield* Ref.make<readonly AuthorizedCall[]>([]);
  const plainCalls = yield* Ref.make<readonly ProcessResourceLaunchRequest[]>(
    [],
  );
  const piRpcRevocations = yield* Ref.make<readonly string[]>([]);
  const manager: ProcessResourceManagerService & {
    readonly [processResourceManagerAuthorizedSpawn]: (
      request: ProcessResourceLaunchRequest,
      authorization?: ProcessLaunchAuthorization,
    ) => ReturnType<ProcessResourceManagerService["spawn"]>;
    readonly [processResourceManagerRevokePiRpcAuthorization]: (
      authorizationRevision: string,
    ) => Effect.Effect<{
      readonly matchedTrees: number;
      readonly state: "clean";
    }>;
  } = {
    activeCount: Effect.succeed(0),
    health: Effect.succeed(fakeHealth()),
    [processResourceManagerAuthorizedSpawn]: (request, authorization) =>
      Ref.update(authorizedCalls, (current) => [
        ...current,
        { authorization, request },
      ]).pipe(Effect.as(fakeManaged())),
    [processResourceManagerRevokePiRpcAuthorization]: (authorizationRevision) =>
      Ref.update(piRpcRevocations, (current) => [
        ...current,
        authorizationRevision,
      ]).pipe(Effect.as({ matchedTrees: 1, state: "clean" as const })),
    refresh: Effect.void,
    spawn: (request) =>
      Ref.update(plainCalls, (current) => [...current, request]).pipe(
        Effect.as(fakeManaged()),
      ),
  };
  const wrapped = yield* withCodexIntegrationAuthorization({
    ...(checkContainment === undefined ? {} : { checkContainment }),
    databasePath,
    enabled: true,
    manager,
  });
  return { authorizedCalls, piRpcRevocations, plainCalls, wrapped };
});

const seedAuthorization = (
  databasePath: string,
  ownerKinds: readonly ("codex-probe" | "codex-session")[] = [
    "codex-probe",
    "codex-session",
  ],
): void => {
  const database = makeMigratedTestDatabaseFile(
    databasePath,
    "2024-08-16T10:00:00.000Z",
  );
  createCodexIntegrationPlan(database, {
    commandId: "command_plan_seed",
    planId: "plan_seed",
    recordedAt: "2024-08-16T10:00:01.000Z",
    requestDigest: "digest_plan_seed",
    target: {
      adapterVersion: "codex-0.147.0",
      executableIdentity: {
        device: "16777234",
        inode: "123456789",
        sizeBytes: "1048576",
      },
      executablePath: "/opt/maia/bin/codex",
      executableSha256:
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      ownerKinds,
      sandboxPolicyRevision: "sandbox-v1",
      vouchPolicyRevision: "vouch-v1",
    },
  });
  applyCodexIntegrationAuthorization(database, {
    commandId: "command_apply_seed",
    planId: "plan_seed",
    policy: {
      adapterVersion: "codex-0.147.0",
      sandboxPolicyRevision: "sandbox-v1",
      vouchPolicyRevision: "vouch-v1",
    },
    recordedAt: "2024-08-16T10:00:02.000Z",
    requestDigest: "digest_apply_seed",
  });
  database.close();
};

const seedPermit = (
  databasePath: string,
  state: "dispatching" | "issued" | "started",
  {
    containment,
    year = "2024",
  }: { readonly containment?: object; readonly year?: string } = {},
): { readonly permitId: string; readonly revision: string } => {
  seedAuthorization(databasePath);
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  const issued = issueCodexIntegrationPermit(database, {
    commandId: "command_issue_seed",
    fenceId: "fence_seed",
    ownerKind: "codex-probe",
    policy: {
      adapterVersion: "codex-0.147.0",
      sandboxPolicyRevision: "sandbox-v1",
      vouchPolicyRevision: "vouch-v1",
    },
    recordedAt: `${year}-08-16T10:00:03.000Z`,
    requestDigest: "digest_issue_seed",
    scopeCommandId: "scope_issue_seed",
  });
  if (state === "issued") {
    database.close();
    return { permitId: issued.permit.id, revision: "1" };
  }
  dispatchCodexIntegrationPermit(database, {
    commandId: "command_dispatch_seed",
    permitId: issued.permit.id,
    policy: {
      adapterVersion: "codex-0.147.0",
      sandboxPolicyRevision: "sandbox-v1",
      vouchPolicyRevision: "vouch-v1",
    },
    recordedAt: `${year}-08-16T10:00:03.100Z`,
    requestDigest: "digest_dispatch_seed",
    revision: "1",
  });
  if (state === "started") {
    startCodexIntegrationPermit(database, {
      commandId: "command_start_seed",
      ...(containment === undefined
        ? {}
        : { containmentJson: JSON.stringify(containment) }),
      permitId: issued.permit.id,
      policy: {
        adapterVersion: "codex-0.147.0",
        sandboxPolicyRevision: "sandbox-v1",
        vouchPolicyRevision: "vouch-v1",
      },
      processTreeId: "process_seed",
      recordedAt: `${year}-08-16T10:00:03.200Z`,
      requestDigest: "digest_start_seed",
      revision: "1",
    });
  }
  database.close();
  return { permitId: issued.permit.id, revision: "1" };
};

const createDatabasePath = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-codex-auth-manager-"));
  roots.push(root);
  return join(root, "node.sqlite");
};

const readPermitTerminal = (
  databasePath: string,
  permitId: string,
): { readonly reason?: string; readonly state: string } => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  const row = database
    .prepare(
      `SELECT state AS state, terminal_reason AS terminalReason
       FROM integration_authorization_permits
       WHERE permit_id = ?`,
    )
    .get(permitId) as
    | undefined
    | { readonly state: string; readonly terminalReason: null | string };
  database.close();
  if (row === undefined) {
    throw new Error("permit row not found");
  }
  return row.terminalReason === null
    ? { state: row.state }
    : { reason: row.terminalReason, state: row.state };
};

const readAuthorizationState = (databasePath: string): string => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  const row = database
    .prepare(
      `SELECT state AS state
       FROM integration_authorization_revisions
       ORDER BY authorization_revision DESC
       LIMIT 1`,
    )
    .get() as undefined | { readonly state: string };
  database.close();
  if (row === undefined) {
    throw new Error("authorization row not found");
  }
  return row.state;
};

const hashSuffix = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 48);

const insertSettleReplayConflict = (
  databasePath: string,
  permitId: string,
  reason: "cleanup_unknown" | "completed" | "failed",
): void => {
  const commandId = `ia.settle.${hashSuffix(`${permitId}:${reason}`)}`;
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  database
    .prepare(
      `INSERT INTO integration_authorization_command_replays(
        command_id, method, request_digest, result_json, created_at
      ) VALUES (?, 'integration.permit.settle', ?, '{}', ?)`,
    )
    .run(commandId, "digest_conflict", "2024-08-16T10:00:05.000Z");
  database.close();
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const requirePrivatePiManager = (
  manager: ProcessResourceManagerService,
): ProcessResourceManagerWithAuthorizedSpawn &
  ProcessResourceManagerWithPiRpcRevocation => {
  if (hasAuthorizedSpawn(manager) && hasPiRpcAuthorizationRevocation(manager))
    return manager;
  throw new Error("expected private Pi manager capabilities");
};

const observePrivatePiCapabilities = Effect.fn(
  "CodexAuthManagerTest.observePrivatePiCapabilities",
)(function* (databasePath: string) {
  const { authorizedCalls, piRpcRevocations, wrapped } =
    yield* createWrappedManager(databasePath);
  const codexLaunch = yield* Effect.result(wrapped.spawn(baseRequest()));
  const generatedCodex = (yield* Ref.get(authorizedCalls))[0]?.authorization
    ?.codex;
  if (generatedCodex === undefined)
    throw new Error("expected generated Codex authorization");
  const privateManager = requirePrivatePiManager(wrapped);
  const request = piRequest();
  const piLaunch = yield* Effect.result(
    privateManager[processResourceManagerAuthorizedSpawn](request, {
      piRpc: piAuthorization(request),
    }),
  );
  const injectedCodex = yield* Effect.result(
    privateManager[processResourceManagerAuthorizedSpawn](baseRequest(), {
      codex: generatedCodex,
    }),
  );
  const revocation =
    yield* privateManager[processResourceManagerRevokePiRpcAuthorization](
      "pi_revision_1",
    );
  return {
    authorizedCalls: yield* Ref.get(authorizedCalls),
    codexLaunch,
    injectedCodex,
    piLaunch,
    revocation,
    revocations: yield* Ref.get(piRpcRevocations),
  };
});

const burstSessionRequest = (
  burst: number,
  index: number,
): ProcessResourceLaunchRequest => ({
  ...baseRequest(),
  owner: {
    commandId: `command_burst_${String(burst)}_${String(index)}`,
    kind: "codex-session",
    sessionId: `session_burst_${String(burst)}_${String(index)}`,
    workspaceId: "workspace_01",
  },
});

describe("codex integration authorization manager", () => {
  it("fails closed before base manager spawn when no authorization exists", async () => {
    const databasePath = await createDatabasePath();
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, plainCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          const launch = yield* Effect.result(wrapped.spawn(baseRequest()));
          return {
            authorizedCalls: (yield* Ref.get(authorizedCalls)).length,
            launch,
            plainCalls: (yield* Ref.get(plainCalls)).length,
          };
        }),
      ),
    );

    expect(result.authorizedCalls).toBe(0);
    expect(result.plainCalls).toBe(0);
    expect(result.launch).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "transport_failed",
        message: "The process consumer is not source-enabled.",
      },
    });
  });

  it("preserves only Pi private delegation through the Codex wrapper", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(observePrivatePiCapabilities(databasePath)),
    );

    expect(observed.codexLaunch).toMatchObject({ _tag: "Success" });
    expect(observed.piLaunch).toMatchObject({ _tag: "Success" });
    expect(observed.injectedCodex).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
    expect(observed.authorizedCalls).toHaveLength(2);
    expect(observed.authorizedCalls[1]?.authorization?.piRpc).toBeDefined();
    expect(observed.revocation).toEqual({ matchedTrees: 1, state: "clean" });
    expect(observed.revocations).toEqual(["pi_revision_1"]);
  });

  it("hands the adoption of a kept Terminal to the base manager and offers none the base lacks", async () => {
    const databasePath = await createDatabasePath();
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const reached = yield* Ref.make<readonly string[]>([]);
          const adopting: ProcessResourceManagerWithAdoption = {
            activeCount: Effect.succeed(0),
            health: Effect.succeed(fakeHealth()),
            [processResourceManagerAdopt]: (input) =>
              Ref.update(reached, (current) => [
                ...current,
                input.request.interactiveTerminal?.terminalId ?? "",
              ]).pipe(
                Effect.andThen(
                  Effect.fail(
                    makeNodeRuntimeError(
                      "transport_failed",
                      "The base manager was reached.",
                    ),
                  ),
                ),
              ),
            refresh: Effect.void,
            spawn: () => Effect.succeed(fakeManaged()),
          };
          const wrapped = yield* withCodexIntegrationAuthorization({
            databasePath,
            enabled: true,
            manager: adopting,
          });
          const plain = (yield* createWrappedManager(databasePath)).wrapped;
          const failure = hasAdoption(wrapped)
            ? yield* Effect.flip(
                wrapped[processResourceManagerAdopt]({
                  adoption: keptTerminalAdoption,
                  request: keptTerminalRecord("terminal_adopt").request,
                }),
              )
            : undefined;
          return {
            failure: failure?.message,
            plainAdopts: hasAdoption(plain),
            reached: yield* Ref.get(reached),
            wrappedAdopts: hasAdoption(wrapped),
          };
        }),
      ),
    );

    expect(observed).toEqual({
      failure: "The base manager was reached.",
      plainAdopts: false,
      reached: ["terminal_adopt"],
      wrappedAdopts: true,
    });
  });

  it("enforces owner allowlist and uses only the private authorized-spawn seam", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath, ["codex-probe"]);
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, plainCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          const probe = yield* Effect.result(wrapped.spawn(baseRequest()));
          const session = yield* Effect.result(
            wrapped.spawn({
              ...baseRequest(),
              owner: {
                commandId: "command_session_01",
                kind: "codex-session",
                sessionId: "session_01",
                workspaceId: "workspace_01",
              },
            }),
          );
          return {
            authorized: yield* Ref.get(authorizedCalls),
            plainCalls: (yield* Ref.get(plainCalls)).length,
            probe,
            session,
          };
        }),
      ),
    );

    expect(observed.probe).toMatchObject({ _tag: "Success" });
    expect(observed.session).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
    expect(observed.plainCalls).toBe(0);
    expect(observed.authorized).toHaveLength(1);
    expect(observed.authorized[0]?.authorization?.codex).toBeDefined();
    expect(
      Object.prototype.hasOwnProperty.call(
        observed.authorized[0]?.request ?? {},
        "codexIntegrationAuthorization",
      ),
    ).toBe(false);
  });

  it("denies pre-start when revocation wins dispatching race", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          const authorization = (yield* Ref.get(authorizedCalls))[0]
            ?.authorization?.codex;
          if (authorization === undefined) {
            throw new Error("expected codex authorization");
          }
          const database = new DatabaseSync(databasePath);
          configureDatabase(database);
          beginCodexIntegrationRevocation(database, {
            commandId: "command_revoke_race",
            recordedAt: new Date().toISOString(),
            requestDigest: "digest_revoke_race",
          });
          database.close();
          const denied = yield* Effect.result(
            authorization.onPreparedToStart("process_prestart_revoke"),
          );
          return {
            denied,
            permit: readPermitTerminal(databasePath, authorization.permitId),
          };
        }),
      ),
    );

    expect(observed.denied).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
    expect(observed.permit).toEqual({ state: "dispatching" });
  });

  it("denies pre-start when the permit expires before START", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          const authorization = (yield* Ref.get(authorizedCalls))[0]
            ?.authorization?.codex;
          if (authorization === undefined) {
            throw new Error("expected codex authorization");
          }
          const database = new DatabaseSync(databasePath);
          configureDatabase(database);
          database
            .prepare(
              `UPDATE integration_authorization_permits
               SET issued_at = '2024-08-16T09:59:58.000Z',
                   issued_at_ms = 1723802398000,
                   dispatching_at = '2024-08-16T09:59:59.000Z',
                   dispatching_at_ms = 1723802399000,
                   expires_at = '2024-08-16T10:00:00.000Z',
                   expires_at_ms = 1723802400000
               WHERE permit_id = ?`,
            )
            .run(authorization.permitId);
          database.close();
          const denied = yield* Effect.result(
            authorization.onPreparedToStart("process_prestart_expired"),
          );
          return {
            denied,
            permit: readPermitTerminal(databasePath, authorization.permitId),
          };
        }),
      ),
    );

    expect(observed.denied).toMatchObject({
      _tag: "Failure",
      failure: { code: "deadline_exceeded", retryable: true },
    });
    expect(observed.permit).toEqual({ state: "dispatching" });
  });

  it("allows completed settlement after denied START without fencing an active authorization", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          const authorization = (yield* Ref.get(authorizedCalls))[0]
            ?.authorization?.codex;
          if (authorization === undefined) {
            throw new Error("expected codex authorization");
          }
          const database = new DatabaseSync(databasePath);
          configureDatabase(database);
          database
            .prepare(
              `UPDATE integration_authorization_permits
               SET issued_at = '2024-08-16T09:59:58.000Z',
                   issued_at_ms = 1723802398000,
                   dispatching_at = '2024-08-16T09:59:59.000Z',
                   dispatching_at_ms = 1723802399000,
                   expires_at = '2024-08-16T10:00:00.000Z',
                   expires_at_ms = 1723802400000
               WHERE permit_id = ?`,
            )
            .run(authorization.permitId);
          database.close();
          const denied = yield* Effect.result(
            authorization.onPreparedToStart(
              "process_prestart_completed_cleanup",
            ),
          );
          const settled = yield* Effect.result(
            authorization.onTreeSettled("completed"),
          );
          return {
            authorizationState: readAuthorizationState(databasePath),
            denied,
            permit: readPermitTerminal(databasePath, authorization.permitId),
            settled,
          };
        }),
      ),
    );

    expect(observed.denied).toMatchObject({
      _tag: "Failure",
      failure: { code: "deadline_exceeded" },
    });
    expect(observed.settled).toMatchObject({ _tag: "Success" });
    expect(observed.permit).toEqual({
      reason: "completed",
      state: "terminal",
    });
    expect(observed.authorizationState).toBe("active");
  });

  it("keeps one storage connection through a launch, closes it with its scope, and settles a tree that ends after that", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    // SQLite deletes the log when the last connection to the file closes: between steps, the log stays while the manager keeps its connection.
    const logHeld = () => existsSync(`${databasePath}-wal`);
    const { authorization, held } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          const afterRecovery = logHeld();
          yield* wrapped.spawn(baseRequest());
          const afterLaunch = logHeld();
          const launched = (yield* Ref.get(authorizedCalls))[0]?.authorization
            ?.codex;
          if (launched === undefined) {
            throw new Error("expected codex authorization");
          }
          yield* launched.onPreparedToStart("process_held_connection", {
            ...darwinTree,
            processGroupId: 6001,
          });
          return {
            authorization: launched,
            held: [afterRecovery, afterLaunch, logHeld()],
          };
        }),
      ),
    );
    const afterScope = logHeld();
    const settled = await Effect.runPromise(
      Effect.result(authorization.onTreeSettled("completed")),
    );

    expect(held).toEqual([true, true, true]);
    expect(afterScope).toBe(false);
    expect(settled).toMatchObject({ _tag: "Success" });
    expect(logHeld()).toBe(false);
    expect(readPermitTerminal(databasePath, authorization.permitId)).toEqual({
      reason: "completed",
      state: "terminal",
    });
    expect(readAuthorizationState(databasePath)).toBe("active");
  });

  it("settles a late START as expired and keeps the authorization usable", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          const authorization = (yield* Ref.get(authorizedCalls))[0]
            ?.authorization?.codex;
          if (authorization === undefined) {
            throw new Error("expected codex authorization");
          }
          const database = new DatabaseSync(databasePath);
          configureDatabase(database);
          database
            .prepare(
              `UPDATE integration_authorization_permits
               SET issued_at = '2024-08-16T09:59:58.000Z',
                   issued_at_ms = 1723802398000,
                   dispatching_at = '2024-08-16T09:59:59.000Z',
                   dispatching_at_ms = 1723802399000,
                   expires_at = '2024-08-16T10:00:00.000Z',
                   expires_at_ms = 1723802400000
               WHERE permit_id = ?`,
            )
            .run(authorization.permitId);
          database.close();
          const denied = yield* Effect.result(
            authorization.onPreparedToStart(
              "process_prestart_cleanup_unknown_terminal",
            ),
          );
          const settled = yield* Effect.result(
            authorization.onTreeSettled("cleanup_unknown"),
          );
          const nextLaunch = yield* Effect.result(
            wrapped.spawn({
              ...baseRequest(),
              owner: { commandId: "command_probe_04", kind: "codex-probe" },
            }),
          );
          return {
            authorizationState: readAuthorizationState(databasePath),
            denied,
            nextLaunch,
            permit: readPermitTerminal(databasePath, authorization.permitId),
            settled,
          };
        }),
      ),
    );

    expect(observed.denied).toMatchObject({
      _tag: "Failure",
      failure: { code: "deadline_exceeded" },
    });
    expect(observed.settled).toMatchObject({ _tag: "Success" });
    expect(observed.permit).toEqual({ reason: "expired", state: "terminal" });
    expect(observed.authorizationState).toBe("active");
    expect(observed.nextLaunch).toMatchObject({ _tag: "Success" });
  });

  it("recovery settles a denied START permit without fencing on restart", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const permitId = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          const authorization = (yield* Ref.get(authorizedCalls))[0]
            ?.authorization?.codex;
          if (authorization === undefined) {
            throw new Error("expected codex authorization");
          }
          const database = new DatabaseSync(databasePath);
          configureDatabase(database);
          database
            .prepare(
              `UPDATE integration_authorization_permits
               SET issued_at = '2024-08-16T09:59:58.000Z',
                   issued_at_ms = 1723802398000,
                   dispatching_at = '2024-08-16T09:59:59.000Z',
                   dispatching_at_ms = 1723802399000,
                   expires_at = '2024-08-16T10:00:00.000Z',
                   expires_at_ms = 1723802400000
               WHERE permit_id = ?`,
            )
            .run(authorization.permitId);
          database.close();
          const denied = yield* Effect.result(
            authorization.onPreparedToStart("process_prestart_restart"),
          );
          expect(denied).toMatchObject({
            _tag: "Failure",
            failure: { code: "deadline_exceeded" },
          });
          return authorization.permitId;
        }),
      ),
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* createWrappedManager(databasePath);
        }),
      ),
    );

    expect(readPermitTerminal(databasePath, permitId)).toEqual({
      reason: "failed",
      state: "terminal",
    });
    expect(readAuthorizationState(databasePath)).toBe("active");
  });

  it("keeps eight parallel Session launches with a slow START usable, burst after burst and across a contained crash", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    /** Hashing the vouched binary and the helper handshake take 3 seconds. */
    const delayOpenStarts = () => {
      const database = new DatabaseSync(databasePath);
      configureDatabase(database);
      database.exec(
        `UPDATE integration_authorization_permits
         SET issued_at_ms = issued_at_ms - 3000,
             issued_at = strftime('%Y-%m-%dT%H:%M:%fZ', (issued_at_ms - 3000) / 1000.0, 'unixepoch'),
             dispatching_at_ms = dispatching_at_ms - 3000,
             dispatching_at = strftime('%Y-%m-%dT%H:%M:%fZ', (dispatching_at_ms - 3000) / 1000.0, 'unixepoch'),
             expires_at_ms = expires_at_ms - 3000,
             expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', (expires_at_ms - 3000) / 1000.0, 'unixepoch')
         WHERE state <> 'terminal'`,
      );
      database.close();
    };
    const burst = (number: number, settle: boolean) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { checker } = yield* scriptedChecks(["ended"]);
          const { authorizedCalls, wrapped } = yield* createWrappedManager(
            databasePath,
            checker,
          );
          yield* Effect.all(
            Array.from({ length: 8 }, (_, index) =>
              wrapped.spawn(burstSessionRequest(number, index)),
            ),
            { concurrency: 8, discard: true },
          );
          const authorizations = (yield* Ref.get(authorizedCalls)).flatMap(
            (call) =>
              call.authorization?.codex === undefined
                ? []
                : [call.authorization.codex],
          );
          delayOpenStarts();
          const started = yield* Effect.all(
            authorizations.map((authorization, index) =>
              Effect.result(
                authorization.onPreparedToStart(
                  `process_burst_${String(number)}_${String(index)}`,
                  { ...darwinTree, processGroupId: 5000 + index },
                ),
              ),
            ),
            { concurrency: 8 },
          );
          if (settle)
            yield* Effect.all(
              authorizations.map((authorization) =>
                authorization.onTreeSettled("completed"),
              ),
              { concurrency: 8, discard: true },
            );
          return {
            launches: authorizations.length,
            started: started.filter((result) => result._tag === "Success")
              .length,
          };
        }),
      );
    const unsettledPermits = (): number => {
      const database = new DatabaseSync(databasePath);
      configureDatabase(database);
      const row = database
        .prepare(
          `SELECT count(*) AS count FROM integration_authorization_permits
           WHERE state <> 'terminal'`,
        )
        .get() as { readonly count: number };
      database.close();
      return row.count;
    };

    const healthy = () => ({
      authorization: readAuthorizationState(databasePath),
      unsettled: unsettledPermits(),
    });
    const settledBursts = await Effect.runPromise(
      Effect.forEach([1, 2, 3], (number) =>
        Effect.map(burst(number, true), (result) => ({
          ...result,
          ...healthy(),
        })),
      ),
    );
    expect(settledBursts).toEqual(
      Array.from({ length: 3 }, () => ({
        authorization: "active",
        launches: 8,
        started: 8,
        unsettled: 0,
      })),
    );
    // The Node dies with eight running trees; their hosts end them, and the
    // next Node proves it from the recorded process groups.
    await expect(Effect.runPromise(burst(4, false))).resolves.toEqual({
      launches: 8,
      started: 8,
    });
    await expect(Effect.runPromise(burst(5, true))).resolves.toEqual({
      launches: 8,
      started: 8,
    });
    expect(readAuthorizationState(databasePath)).toBe("active");
    expect(unsettledPermits()).toBe(0);
  }, 30_000);

  it("launches a read's probe while eight running Sessions hold their permits", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const probe = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* Effect.all(
            Array.from({ length: 8 }, (_, index) =>
              wrapped.spawn(burstSessionRequest(1, index)),
            ),
            { concurrency: 8, discard: true },
          );
          // Each Session's process runs on, idle or at work: its permit stays unsettled.
          yield* Effect.forEach(
            yield* Ref.get(authorizedCalls),
            (call, index) =>
              call.authorization?.codex?.onPreparedToStart(
                `process_running_${String(index)}`,
                { ...darwinTree, processGroupId: 6000 + index },
              ) ?? Effect.void,
            { discard: true },
          );
          return yield* Effect.result(wrapped.spawn(baseRequest()));
        }),
      ),
    );
    expect(
      probe._tag === "Failure"
        ? { code: probe.failure.code, message: probe.failure.message }
        : "launched",
    ).toBe("launched");
  });

  it("settles eight probes a previous Node left in flight, so a read launches at once after a restart", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const unsettledProbes = (): number => {
      const database = new DatabaseSync(databasePath);
      configureDatabase(database);
      const row = database
        .prepare(
          `SELECT count(*) AS count FROM integration_authorization_permits
           WHERE owner_kind = 'codex-probe' AND state <> 'terminal'`,
        )
        .get() as { readonly count: number };
      database.close();
      return row.count;
    };
    // The Node dies with eight reads in flight: their probes never settle.
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* Effect.forEach(
            Array.from({ length: 8 }, (_, index) => index),
            (index) =>
              wrapped.spawn({
                ...baseRequest(),
                owner: {
                  commandId: `command_probe_lost_${String(index)}`,
                  kind: "codex-probe",
                },
              }),
            { discard: true },
          );
          yield* Effect.forEach(
            (yield* Ref.get(authorizedCalls)).slice(0, 4),
            (call, index) =>
              call.authorization?.codex?.onPreparedToStart(
                `process_lost_${String(index)}`,
                { ...darwinTree, processGroupId: 7000 + index },
              ) ?? Effect.void,
            { discard: true },
          );
        }),
      ),
    );
    const before = unsettledProbes();
    const probe = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { checker } = yield* scriptedChecks(["ended"]);
          const { wrapped } = yield* createWrappedManager(
            databasePath,
            checker,
          );
          const afterRecovery = unsettledProbes();
          const launched = yield* Effect.result(wrapped.spawn(baseRequest()));
          return { afterRecovery, launched: launched._tag };
        }),
      ),
    );
    expect(before).toBe(8);
    expect(probe).toEqual({ afterRecovery: 0, launched: "Success" });
    expect(readAuthorizationState(databasePath)).toBe("active");
  });

  it("treats repeated cleanup_unknown settlement callbacks as idempotent replay", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          const authorization = (yield* Ref.get(authorizedCalls))[0]
            ?.authorization?.codex;
          if (authorization === undefined) {
            throw new Error("expected codex authorization");
          }
          yield* authorization.onPreparedToStart("process_repeated_unknown");
          const first = yield* Effect.result(
            authorization.onTreeSettled("cleanup_unknown"),
          );
          const replay = yield* Effect.result(
            authorization.onTreeSettled("cleanup_unknown"),
          );
          return {
            authorizationState: readAuthorizationState(databasePath),
            first,
            permit: readPermitTerminal(databasePath, authorization.permitId),
            replay,
          };
        }),
      ),
    );

    expect(observed.first).toMatchObject({ _tag: "Success" });
    expect(observed.replay).toMatchObject({ _tag: "Success" });
    expect(observed.permit).toEqual({
      reason: "cleanup_unknown",
      state: "terminal",
    });
    expect(observed.authorizationState).toBe("cleanup_unknown");
  });

  it("recovers dispatching permits of a previous Node process as failed and keeps the authorization active", async () => {
    const databasePath = await createDatabasePath();
    const { permitId } = seedPermit(databasePath, "dispatching");
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* createWrappedManager(databasePath);
        }),
      ),
    );
    expect(readPermitTerminal(databasePath, permitId)).toEqual({
      reason: "failed",
      state: "terminal",
    });
    expect(readAuthorizationState(databasePath)).toBe("active");
  });

  it("records where a started tree lives with its permit", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const permitId = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          const authorization = (yield* Ref.get(authorizedCalls))[0]
            ?.authorization?.codex;
          if (authorization === undefined) {
            throw new Error("expected codex authorization");
          }
          yield* authorization.onPreparedToStart("process_recorded", linuxTree);
          return authorization.permitId;
        }),
      ),
    );
    const database = new DatabaseSync(databasePath);
    const row = database
      .prepare(
        "SELECT containment_json AS value FROM integration_authorization_permits WHERE permit_id = ?",
      )
      .get(permitId);
    database.close();
    expect(JSON.parse(String(row?.value))).toEqual(linuxTree);
  });

  it.each(["2024", "2099"])(
    "settles a permit started in %s as failed once its tree has ended",
    async (year) => {
      const databasePath = await createDatabasePath();
      const { permitId } = seedPermit(databasePath, "started", {
        containment: darwinTree,
        year,
      });
      const checked = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const scripted = yield* scriptedChecks(["ended"]);
            yield* createWrappedManager(databasePath, scripted.checker);
            return yield* Ref.get(scripted.checked);
          }),
        ).pipe(Effect.provide(TestClock.layer())),
      );
      expect(checked).toEqual([darwinTree]);
      expect(readPermitTerminal(databasePath, permitId)).toEqual({
        reason: "failed",
        state: "terminal",
      });
      expect(readAuthorizationState(databasePath)).toBe("active");
    },
  );

  it("waits while the previous host is still ending its tree, then settles failed", async () => {
    const databasePath = await createDatabasePath();
    const { permitId } = seedPermit(databasePath, "started", {
      containment: linuxTree,
    });
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scripted = yield* scriptedChecks([
            ...Array.from({ length: 79 }, () => "alive" as const),
            "ended",
          ]);
          const recovery = yield* Effect.forkChild(
            createWrappedManager(databasePath, scripted.checker),
          );
          yield* TestClock.adjust("7800 millis");
          const early = readPermitTerminal(databasePath, permitId);
          yield* TestClock.adjust("200 millis");
          yield* Fiber.join(recovery);
          return { early, late: readPermitTerminal(databasePath, permitId) };
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(observed.early.state).not.toBe("terminal");
    expect(observed.late).toEqual({ reason: "failed", state: "terminal" });
    expect(readAuthorizationState(databasePath)).toBe("active");
  });

  it("keeps a started permit fenced when part of its tree outlives the host's grace", async () => {
    const databasePath = await createDatabasePath();
    const { permitId } = seedPermit(databasePath, "started", {
      containment: darwinTree,
    });
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scripted = yield* scriptedChecks(["alive"]);
          const recovery = yield* Effect.forkChild(
            createWrappedManager(databasePath, scripted.checker),
          );
          yield* TestClock.adjust("4900 millis");
          const early = readPermitTerminal(databasePath, permitId);
          yield* TestClock.adjust("100 millis");
          yield* Fiber.join(recovery);
          return { early, late: readPermitTerminal(databasePath, permitId) };
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(observed.early.state).not.toBe("terminal");
    expect(observed.late).toEqual({
      reason: "cleanup_unknown",
      state: "terminal",
    });
    expect(readAuthorizationState(databasePath)).toBe("cleanup_unknown");
  });

  it("keeps a started permit fenced when its tree cannot be checked", async () => {
    const databasePath = await createDatabasePath();
    const { permitId } = seedPermit(databasePath, "started", {
      containment: linuxTree,
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scripted = yield* scriptedChecks(["unknown"]);
          const recovery = yield* Effect.forkChild(
            createWrappedManager(databasePath, scripted.checker),
          );
          yield* TestClock.adjust("8 seconds");
          yield* Fiber.join(recovery);
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(readPermitTerminal(databasePath, permitId)).toEqual({
      reason: "cleanup_unknown",
      state: "terminal",
    });
    expect(readAuthorizationState(databasePath)).toBe("cleanup_unknown");
  });

  it("asks about a Windows job once the host's grace has passed", async () => {
    const recoverJob = (check: "ended" | "unknown") =>
      Effect.promise(createDatabasePath).pipe(
        Effect.flatMap((databasePath) =>
          Effect.scoped(
            Effect.gen(function* () {
              const { permitId } = seedPermit(databasePath, "started", {
                containment: { kind: "windows_job" },
              });
              const scripted = yield* scriptedChecks([check]);
              const recovery = yield* Effect.forkChild(
                createWrappedManager(databasePath, scripted.checker),
              );
              yield* TestClock.adjust("7900 millis");
              const early = readPermitTerminal(databasePath, permitId);
              const checkedEarly = (yield* Ref.get(scripted.checked)).length;
              yield* TestClock.adjust("100 millis");
              yield* Fiber.join(recovery);
              return {
                authorization: readAuthorizationState(databasePath),
                checkedEarly,
                early: early.state,
                late: readPermitTerminal(databasePath, permitId),
              };
            }),
          ),
        ),
        Effect.provide(TestClock.layer()),
      );
    await expect(Effect.runPromise(recoverJob("ended"))).resolves.toEqual({
      authorization: "active",
      checkedEarly: 0,
      early: "started",
      late: { reason: "failed", state: "terminal" },
    });
    await expect(Effect.runPromise(recoverJob("unknown"))).resolves.toEqual({
      authorization: "cleanup_unknown",
      checkedEarly: 0,
      early: "started",
      late: { reason: "cleanup_unknown", state: "terminal" },
    });
  });

  it("keeps a started permit fenced when its stored record is not one Maia wrote", async () => {
    const databasePath = await createDatabasePath();
    const { permitId } = seedPermit(databasePath, "started", {
      containment: { kind: "darwin_process_group", processGroupId: 1 },
    });
    const checked = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scripted = yield* scriptedChecks(["ended"]);
          yield* createWrappedManager(databasePath, scripted.checker);
          return yield* Ref.get(scripted.checked);
        }),
      ),
    );
    expect(checked).toEqual([]);
    expect(readPermitTerminal(databasePath, permitId)).toEqual({
      reason: "cleanup_unknown",
      state: "terminal",
    });
  });

  it("keeps a started permit fenced as cleanup_unknown where nothing proves its tree ended", async () => {
    const databasePath = await createDatabasePath();
    const { permitId } = seedPermit(databasePath, "started");
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* createWrappedManager(databasePath);
        }),
      ),
    );
    expect(readPermitTerminal(databasePath, permitId)).toEqual({
      reason: "cleanup_unknown",
      state: "terminal",
    });
    expect(readAuthorizationState(databasePath)).toBe("cleanup_unknown");
  });

  it("recovers issued permits without enabling stale launch authority", async () => {
    const databasePath = await createDatabasePath();
    const { permitId } = seedPermit(databasePath, "issued");
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* createWrappedManager(databasePath);
        }),
      ),
    );
    const terminal = readPermitTerminal(databasePath, permitId);
    expect(terminal.state).toBe("terminal");
    expect(["expired", "failed"]).toContain(terminal.reason);
    expect(readAuthorizationState(databasePath)).toBe("active");
  });

  it("serializes concurrent cleanup_unknown settlements under one authorization revision", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          yield* wrapped.spawn({
            ...baseRequest(),
            owner: { commandId: "command_probe_02", kind: "codex-probe" },
          });
          const authorizations = (yield* Ref.get(authorizedCalls))
            .map((call) => call.authorization?.codex)
            .filter(
              (
                authorization,
              ): authorization is NonNullable<
                ProcessLaunchAuthorization["codex"]
              > => authorization !== undefined,
            );
          expect(authorizations).toHaveLength(2);
          yield* Effect.all(
            authorizations.map((authorization, index) =>
              authorization.onPreparedToStart(
                `process_concurrent_${String(index + 1)}`,
              ),
            ),
            { concurrency: 2, discard: true },
          );
          yield* Effect.all(
            authorizations.map((authorization) =>
              authorization.onTreeSettled("cleanup_unknown"),
            ),
            { concurrency: 2, discard: true },
          );
          return {
            authorizationState: readAuthorizationState(databasePath),
            permits: authorizations.map((authorization) =>
              readPermitTerminal(databasePath, authorization.permitId),
            ),
          };
        }),
      ),
    );

    expect(observed.authorizationState).toBe("cleanup_unknown");
    expect(observed.permits).toEqual([
      { reason: "cleanup_unknown", state: "terminal" },
      { reason: "cleanup_unknown", state: "terminal" },
    ]);
  });

  it("keeps callbacks durable after the wrapper scope closes", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const authorization = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          const codex = (yield* Ref.get(authorizedCalls))[0]?.authorization
            ?.codex;
          if (codex === undefined) {
            throw new Error("expected codex authorization");
          }
          return codex;
        }),
      ),
    );
    await Effect.runPromise(
      authorization.onPreparedToStart("process_scope_closed_callback"),
    );
    await Effect.runPromise(authorization.onTreeSettled("completed"));

    expect(readPermitTerminal(databasePath, authorization.permitId)).toEqual({
      reason: "completed",
      state: "terminal",
    });
  });

  it("issues a fresh permit when the same durable owner launches after settlement", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          const first = (yield* Ref.get(authorizedCalls))[0]?.authorization
            ?.codex;
          if (first === undefined) throw new Error("expected first permit");
          yield* first.onPreparedToStart("process_repeated_owner_first");
          yield* first.onTreeSettled("completed");
          yield* wrapped.spawn(baseRequest());
          const second = (yield* Ref.get(authorizedCalls))[1]?.authorization
            ?.codex;
          if (second === undefined) throw new Error("expected second permit");
          yield* second.onPreparedToStart("process_repeated_owner_second");
          yield* second.onTreeSettled("completed");
          return { first: first.permitId, second: second.permitId };
        }),
      ),
    );

    expect(observed.second).not.toBe(observed.first);
    expect(readPermitTerminal(databasePath, observed.first)).toEqual({
      reason: "completed",
      state: "terminal",
    });
    expect(readPermitTerminal(databasePath, observed.second)).toEqual({
      reason: "completed",
      state: "terminal",
    });
  });

  it("engages the local fail-closed fence after settlement persistence fails", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(baseRequest());
          const authorization = (yield* Ref.get(authorizedCalls))[0]
            ?.authorization?.codex;
          if (authorization === undefined) {
            throw new Error("expected codex authorization");
          }
          insertSettleReplayConflict(
            databasePath,
            authorization.permitId,
            "cleanup_unknown",
          );
          const settlement = yield* Effect.result(
            authorization.onTreeSettled("cleanup_unknown"),
          );
          const nextLaunch = yield* Effect.result(
            wrapped.spawn({
              ...baseRequest(),
              owner: { commandId: "command_probe_03", kind: "codex-probe" },
            }),
          );
          return {
            authorizedCalls: (yield* Ref.get(authorizedCalls)).length,
            nextLaunch,
            settlement,
          };
        }),
      ),
    );

    expect(observed.settlement).toMatchObject({
      _tag: "Failure",
      failure: { code: "storage_conflict" },
    });
    expect(observed.nextLaunch).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "transport_failed",
        message:
          "The process consumer is locally fenced after a durable authorization failure.",
      },
    });
    expect(observed.authorizedCalls).toBe(1);
  });

  it("fails acquisition closed when recovery replay state conflicts", async () => {
    const databasePath = await createDatabasePath();
    const { permitId } = seedPermit(databasePath, "dispatching");
    insertSettleReplayConflict(databasePath, permitId, "failed");

    const observed = await Effect.runPromise(
      Effect.result(
        Effect.scoped(
          Effect.gen(function* () {
            yield* createWrappedManager(databasePath);
          }),
        ),
      ),
    );

    expect(observed).toMatchObject({
      _tag: "Failure",
      failure: { code: "storage_conflict" },
    });
  });
});

const claudeExecutable = "/state/integrations/claude-code/abc/claude";

const claudePolicy = {
  adapterVersion: "claude-agent-sdk-v1",
  sandboxPolicyRevision: "adr-009-claude-read-v1",
  vouchPolicyRevision: "adr-009-claude-vouch-v1",
} as const;

const claudeRequest = (
  overrides: Partial<ProcessResourceLaunchRequest> = {},
): ProcessResourceLaunchRequest => ({
  ...baseRequest(),
  executable: claudeExecutable,
  owner: {
    commandId: "command_claude_session",
    kind: "claude-code-session",
    sessionId: "session_claude",
    workspaceId: "workspace_claude",
  },
  ...overrides,
});

const seedClaudeAuthorization = (databasePath: string): void => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, "2024-08-16T10:00:00.000Z");
  createIntegrationPlan(database, {
    commandId: "command_plan_claude_seed",
    integration: "claude-code",
    planId: "plan_claude_seed",
    recordedAt: "2024-08-16T10:00:04.000Z",
    requestDigest: "digest_plan_claude_seed",
    target: {
      ...claudePolicy,
      executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
      executablePath: claudeExecutable,
      executableSha256: "c".repeat(64),
      ownerKinds: ["claude-code-session"],
    },
  });
  applyIntegrationAuthorization(database, {
    commandId: "command_apply_claude_seed",
    integration: "claude-code",
    planId: "plan_claude_seed",
    policy: claudePolicy,
    recordedAt: "2024-08-16T10:00:05.000Z",
    requestDigest: "digest_apply_claude_seed",
  });
  database.close();
};

const seedDispatchingClaudePermit = (databasePath: string): string => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  const issued = issueIntegrationPermit(database, {
    commandId: "command_issue_claude_seed",
    fenceId: "fence_claude_seed",
    integration: "claude-code",
    ownerKind: "claude-code-session",
    policy: claudePolicy,
    recordedAt: "2024-08-16T10:00:06.000Z",
    requestDigest: "digest_issue_claude_seed",
    scopeCommandId: "command_claude_session",
    scopeSessionId: "session_claude",
  });
  dispatchIntegrationPermit(database, {
    commandId: "command_dispatch_claude_seed",
    integration: "claude-code",
    permitId: issued.permit.id,
    policy: claudePolicy,
    recordedAt: "2024-08-16T10:00:06.100Z",
    requestDigest: "digest_dispatch_claude_seed",
    revision: "2",
  });
  database.close();
  return issued.permit.id;
};

const launchOutcomes = Effect.fn("ClaudeAuthManagerTest.launchOutcomes")(
  function* (
    databasePath: string,
    requests: readonly ProcessResourceLaunchRequest[],
  ) {
    const { authorizedCalls, plainCalls, wrapped } =
      yield* createWrappedManager(databasePath);
    const outcomes = yield* Effect.forEach(requests, (request) =>
      Effect.result(wrapped.spawn(request)).pipe(
        Effect.map((outcome) => outcome._tag),
      ),
    );
    return {
      authorized: yield* Ref.get(authorizedCalls),
      outcomes,
      plainCalls: (yield* Ref.get(plainCalls)).length,
    };
  },
);

describe("claude code integration authorization manager", () => {
  it("launches a Claude Code Session under its own active authorization", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    seedClaudeAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(launchOutcomes(databasePath, [claudeRequest()])),
    );
    const authorization = observed.authorized[0]?.authorization;

    expect(observed.outcomes).toEqual(["Success"]);
    expect(observed.plainCalls).toBe(0);
    expect(authorization?.codex).toBeUndefined();
    expect(authorization?.claudeCode).toMatchObject({
      authorizationRevision: "2",
      policy: claudePolicy,
      vouchTarget: {
        adapter: "claude-code",
        executablePath: claudeExecutable,
        ownerKinds: ["claude-code-session"],
        sha256: "c".repeat(64),
      },
    });
  });

  it("denies Claude Code without its authorization, exact executable, or Session owner", async () => {
    const codexOnlyPath = await createDatabasePath();
    seedAuthorization(codexOnlyPath);
    const databasePath = await createDatabasePath();
    seedClaudeAuthorization(databasePath);
    const codexOnly = await Effect.runPromise(
      Effect.scoped(launchOutcomes(codexOnlyPath, [claudeRequest()])),
    );
    const mismatched = await Effect.runPromise(
      Effect.scoped(
        launchOutcomes(databasePath, [
          claudeRequest({ executable: "/opt/maia/bin/codex" }),
          claudeRequest({
            owner: {
              commandId: "command_claude_session",
              kind: "claude-code-session",
              sessionId: "session_claude",
            },
          }),
          baseRequest(),
        ]),
      ),
    );

    expect(codexOnly.outcomes).toEqual(["Failure"]);
    expect(mismatched.outcomes).toEqual(["Failure", "Failure", "Failure"]);
    expect(codexOnly.authorized.length + mismatched.authorized.length).toBe(0);
    expect(codexOnly.plainCalls + mismatched.plainCalls).toBe(0);
  });

  it("recovers a dispatching Claude Code permit as failed on acquisition", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    seedClaudeAuthorization(databasePath);
    const permitId = seedDispatchingClaudePermit(databasePath);
    await Effect.runPromise(Effect.scoped(createWrappedManager(databasePath)));

    expect(readPermitTerminal(databasePath, permitId)).toEqual({
      reason: "failed",
      state: "terminal",
    });
    expect(readAuthorizationState(databasePath)).toBe("active");
  });

  it("forwards per-integration revocation to the base manager", async () => {
    const databasePath = await createDatabasePath();
    const revoked = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const calls = yield* Ref.make<readonly string[]>([]);
          const base: ProcessResourceManagerWithIntegrationRevocation = {
            activeCount: Effect.succeed(0),
            health: Effect.succeed(fakeHealth()),
            [processResourceManagerRevokeIntegrationAuthorization]: (input) =>
              Ref.update(calls, (current) => [
                ...current,
                `${input.integration}:${input.authorizationRevision}`,
              ]).pipe(Effect.as({ matchedTrees: 1, state: "clean" as const })),
            refresh: Effect.void,
            spawn: () => Effect.succeed(fakeManaged()),
          };
          const wrapped = yield* withCodexIntegrationAuthorization({
            databasePath,
            enabled: true,
            manager: base,
          });
          if (!hasIntegrationAuthorizationRevocation(wrapped))
            return { calls: [], cleanup: undefined };
          const cleanup = yield* wrapped[
            processResourceManagerRevokeIntegrationAuthorization
          ]({ authorizationRevision: "2", integration: "claude-code" });
          return { calls: yield* Ref.get(calls), cleanup };
        }),
      ),
    );

    expect(revoked).toEqual({
      calls: ["claude-code:2"],
      cleanup: { matchedTrees: 1, state: "clean" },
    });
  });
});
