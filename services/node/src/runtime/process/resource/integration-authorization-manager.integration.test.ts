import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Clock, Effect, Exit, Fiber, Ref, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it } from "vitest";

import { configureDatabase } from "../../../storage/schema/index.js";
import { makeMigratedTestDatabaseFile } from "../../../testing/database.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";

import {
  type ManagedOrdinaryProcess,
  type ManagedProcess,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerService,
} from "./contract/index.js";
import {
  applyCodexIntegrationAuthorization,
  applyIntegrationAuthorization,
  createCodexIntegrationPlan,
  createIntegrationPlan,
  integrationAuthorizationStoragePolicy,
} from "./integration-authorization/index.js";
import { withCodexIntegrationAuthorization } from "./integration-authorization-manager.js";
import { makeTestProcessResourceManager } from "./testing.js";
import type { ProcessTreeContainmentChecker } from "./tree/index.js";

// A read's probe at the authorization manager, over a real database file: its
// turn, its wait, and what settles its permit.

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const createDatabasePath = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-probe-turns-"));
  roots.push(root);
  return join(root, "node.sqlite");
};

const policy = {
  adapterVersion: "codex-0.147.0",
  sandboxPolicyRevision: "sandbox-v1",
  vouchPolicyRevision: "vouch-v1",
};
const executablePath = "/opt/maia/bin/codex";
const executableSha256 = "0123456789abcdef".repeat(4);

/** A database whose active authorization admits Sessions and probes. */
const seedAuthorization = (databasePath: string): void => {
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
      ...policy,
      executableIdentity: {
        device: "16777234",
        inode: "123456789",
        sizeBytes: "1048576",
      },
      executablePath,
      executableSha256,
      ownerKinds: ["codex-probe", "codex-session"],
    },
  });
  applyCodexIntegrationAuthorization(database, {
    commandId: "command_apply_seed",
    planId: "plan_seed",
    policy,
    recordedAt: "2024-08-16T10:00:02.000Z",
    requestDigest: "digest_apply_seed",
  });
  database.close();
};

const fakeManaged = (): ManagedProcess =>
  ({ control: "process" }) as ManagedProcess;

type AuthorizedCall = {
  readonly authorization?: ProcessLaunchAuthorization;
  readonly request: ProcessResourceLaunchRequest;
};

/** The wrapped manager over a base that records each authorized launch. */
const createWrappedManager = Effect.fn("ProbeTurnsTest.wrap")(function* (
  databasePath: string,
  /** What the base manager does with an authorized launch; it launches by default. */
  launchAuthorized: (
    authorization?: ProcessLaunchAuthorization,
  ) => ReturnType<ProcessResourceManagerService["spawn"]> = () =>
    Effect.succeed(fakeManaged()),
  checkContainment?: ProcessTreeContainmentChecker,
) {
  const authorizedCalls = yield* Ref.make<readonly AuthorizedCall[]>([]);
  const manager = {
    activeCount: Effect.succeed(0),
    health: Effect.die("Health is not read by these tests."),
    [processResourceManagerAuthorizedSpawn]: (
      request: ProcessResourceLaunchRequest,
      authorization?: ProcessLaunchAuthorization,
    ) =>
      Ref.update(authorizedCalls, (current) => [
        ...current,
        { authorization, request },
      ]).pipe(Effect.andThen(launchAuthorized(authorization))),
    refresh: Effect.void,
    spawn: () => Effect.die("A probe launches through the authorized seam."),
  } satisfies ProcessResourceManagerService & {
    readonly [processResourceManagerAuthorizedSpawn]: unknown;
  };
  const wrapped = yield* withCodexIntegrationAuthorization({
    ...(checkContainment === undefined ? {} : { checkContainment }),
    databasePath,
    enabled: true,
    manager,
  });
  return { authorizedCalls, wrapped };
});

const readAuthorizationState = (databasePath: string): string => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  const row = database
    .prepare(
      `SELECT state AS state FROM integration_authorization_revisions
       ORDER BY authorization_revision DESC LIMIT 1`,
    )
    .get() as undefined | { readonly state: string };
  database.close();
  return row?.state ?? "missing";
};

/** The probes that hold a turn at once: what the store lets a probe kind hold unsettled. */
const PROBE_SLOTS =
  integrationAuthorizationStoragePolicy.maxUnsettledPermitsPerOwnerKind;

/** Reads in the flood: the eight served and 24 waiting, plus eight that find no room. */
const FLOOD_READS = 40;

/** A hang guard: ten times the flood's 1.6 s idle run when it runs alone and pays the warm-up. */
const FLOOD_HANG_GUARD_MS = 16_000;

const probeRequest = (name: string): ProcessResourceLaunchRequest => ({
  arguments_: ["app-server"],
  environment: { ["LANG"]: "C" },
  executable: executablePath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner: { commandId: `command_probe_${name}`, kind: "codex-probe" },
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/tmp",
});

const sessionRequest = (name: string): ProcessResourceLaunchRequest => ({
  ...probeRequest(name),
  owner: {
    commandId: `command_session_${name}`,
    kind: "codex-session",
    sessionId: `session_${name}`,
    workspaceId: "workspace_01",
  },
});

/** The time the test clock starts at: after the seeded authorization, as the Node's clock is. */
const SEEDED_CLOCK_MS = Date.parse("2024-08-16T10:00:03.000Z");

const runProbeTurns = <TValue>(
  program: Effect.Effect<TValue, NodeRuntimeError, Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(
      TestClock.setTime(SEEDED_CLOCK_MS).pipe(Effect.andThen(program)),
    ).pipe(Effect.provide(TestClock.layer())),
  );

const launchProbes = (
  wrapped: ProcessResourceManagerService,
  name: string,
  count: number,
) =>
  Effect.forEach(
    Array.from({ length: count }, (_, index) => index),
    (index) => wrapped.spawn(probeRequest(`${name}_${String(index)}`)),
    { discard: true },
  );

/** The trees of the probes launched from call `from` on settle, as when their reads ended. */
const settleProbes = (
  authorizedCalls: Ref.Ref<readonly AuthorizedCall[]>,
  from = 0,
) =>
  Ref.get(authorizedCalls).pipe(
    Effect.flatMap((calls) =>
      Effect.forEach(
        calls.slice(from),
        (call) =>
          call.authorization?.codex?.onTreeSettled("completed") ?? Effect.void,
        { discard: true },
      ),
    ),
  );

const countProbePermits = (databasePath: string, where: string): number => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  const row = database
    .prepare(
      `SELECT count(*) AS count FROM integration_authorization_permits
       WHERE owner_kind = 'codex-probe' AND ${where}`,
    )
    .get() as { readonly count: number };
  database.close();
  return row.count;
};

/** The count of Session permits the store holds in each state. */
const sessionPermitStates = (databasePath: string) => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  const rows = database
    .prepare(
      `SELECT state, count(*) AS count FROM integration_authorization_permits
       WHERE owner_kind = 'codex-session' GROUP BY state ORDER BY state`,
    )
    .all();
  database.close();
  return rows.map((row) => ({ ...row }));
};

const unsettledProbePermits = (databasePath: string): number =>
  countProbePermits(databasePath, "state <> 'terminal'");

const issuedProbePermits = (databasePath: string): number =>
  countProbePermits(databasePath, "1 = 1");

describe("a read's probe at the integration authorization manager", () => {
  it("makes a ninth read's probe wait its turn, and launches it once a probe's permit settles", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await runProbeTurns(
      Effect.gen(function* () {
        const { authorizedCalls, wrapped } =
          yield* createWrappedManager(databasePath);
        yield* launchProbes(wrapped, "held", PROBE_SLOTS);
        const ninth = yield* Effect.forkChild(
          Effect.result(wrapped.spawn(probeRequest("ninth"))),
        );
        yield* TestClock.adjust("2999 millis");
        const whileWaiting = {
          launches: (yield* Ref.get(authorizedCalls)).length,
          settled: ninth.pollUnsafe() !== undefined,
          unsettled: unsettledProbePermits(databasePath),
        };
        const first = (yield* Ref.get(authorizedCalls))[0]?.authorization
          ?.codex;
        yield* first?.onTreeSettled("completed") ?? Effect.void;
        return {
          launches: (yield* Fiber.join(ninth).pipe(
            Effect.andThen(Ref.get(authorizedCalls)),
          )).length,
          ninth: (yield* Fiber.join(ninth))._tag,
          unsettled: unsettledProbePermits(databasePath),
          whileWaiting,
        };
      }),
    );
    expect(observed).toEqual({
      launches: PROBE_SLOTS + 1,
      ninth: "Success",
      unsettled: PROBE_SLOTS,
      whileWaiting: {
        launches: PROBE_SLOTS,
        settled: false,
        unsettled: PROBE_SLOTS,
      },
    });
  });

  it("refuses a read's probe saturated once its wait ran out, having issued no permit", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await runProbeTurns(
      Effect.gen(function* () {
        const { authorizedCalls, wrapped } =
          yield* createWrappedManager(databasePath);
        yield* launchProbes(wrapped, "held", PROBE_SLOTS);
        const ninth = yield* Effect.forkChild(
          Effect.result(wrapped.spawn(probeRequest("ninth"))),
        );
        yield* TestClock.adjust("3 seconds");
        const refused = yield* Fiber.join(ninth);
        const permitsIssued = issuedProbePermits(databasePath);
        // The refused read left nothing held: eight settle, eight more launch.
        yield* settleProbes(authorizedCalls);
        yield* launchProbes(wrapped, "next", PROBE_SLOTS);
        return {
          launches: (yield* Ref.get(authorizedCalls)).length,
          permitsIssued,
          refused,
        };
      }),
    );
    expect(observed.refused).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "saturated",
        message: "The integration authorization's read probes are all in use.",
      },
    });
    expect(observed.permitsIssued).toBe(PROBE_SLOTS);
    expect(observed.launches).toBe(2 * PROBE_SLOTS);
  });

  it(
    "serves eight of 40 reads at once, keeps 24 waiting and refuses the rest without touching storage",
    async () => {
      const databasePath = await createDatabasePath();
      seedAuthorization(databasePath);
      const observed = await runProbeTurns(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          const flood = yield* Effect.forEach(
            Array.from({ length: FLOOD_READS }, (_, index) => index),
            (index) =>
              Effect.forkChild(
                Effect.result(
                  wrapped.spawn(probeRequest(`flood_${String(index)}`)),
                ),
              ),
          );
          yield* TestClock.adjust("1 millis");
          const tags = () => flood.map((fiber) => fiber.pollUnsafe());
          const atOnce = {
            launched: (yield* Ref.get(authorizedCalls)).length,
            refused:
              tags().filter((exit) => exit !== undefined).length -
              (yield* Ref.get(authorizedCalls)).length,
            waiting: tags().filter((exit) => exit === undefined).length,
          };
          yield* TestClock.adjust("3 seconds");
          const results = yield* Effect.forEach(flood, Fiber.join);
          return {
            atOnce,
            permitsIssued: issuedProbePermits(databasePath),
            refusedCodes: [
              ...new Set(
                results.flatMap((result) =>
                  result._tag === "Failure" ? [result.failure.code] : [],
                ),
              ),
            ],
            served: results.filter((result) => result._tag === "Success")
              .length,
          };
        }),
      );
      expect(observed).toEqual({
        atOnce: {
          launched: PROBE_SLOTS,
          refused: FLOOD_READS - 32,
          waiting: 24,
        },
        permitsIssued: PROBE_SLOTS,
        refusedCodes: ["saturated"],
        served: PROBE_SLOTS,
      });
    },
    FLOOD_HANG_GUARD_MS,
  );

  it("settles a probe's permit and frees its turn after a read that ended, a launch the base refused, one it settled and failed, and reads interrupted while they launched or waited", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const base = {
      current: "launch" as "hang" | "launch" | "refuse" | "settle",
    };
    const notStarted = Effect.fail(
      makeNodeRuntimeError("transport_failed", "The probe did not start."),
    );
    const eight = Array.from({ length: PROBE_SLOTS }, (_, index) => index);
    const observed = await runProbeTurns(
      Effect.gen(function* () {
        const { authorizedCalls, wrapped } = yield* createWrappedManager(
          databasePath,
          (authorization) => {
            // The base refuses before it has a tree: it settles nothing.
            if (base.current === "refuse") return notStarted;
            if (base.current === "hang") return Effect.never;
            return base.current === "settle"
              ? (
                  authorization?.codex?.onLaunchFailed("failed") ?? Effect.void
                ).pipe(Effect.andThen(notStarted))
              : Effect.succeed(fakeManaged());
          },
        );
        const failedCodes = (name: string) =>
          Effect.forEach(eight, (index) =>
            Effect.result(
              wrapped.spawn(probeRequest(`${name}_${String(index)}`)),
            ),
          ).pipe(
            Effect.map((results) =>
              results.map((result) =>
                result._tag === "Failure" ? result.failure.code : "launched",
              ),
            ),
          );
        // Reads that ended: each probe started, then its tree settled.
        yield* launchProbes(wrapped, "ended", PROBE_SLOTS);
        yield* settleProbes(authorizedCalls);
        base.current = "refuse";
        const refused = yield* failedCodes("refused");
        const afterRefused = unsettledProbePermits(databasePath);
        base.current = "settle";
        const settledByBase = yield* failedCodes("settled");
        // Reads interrupted while the base launched their probe.
        base.current = "hang";
        const launching = yield* Effect.forEach(eight, (index) =>
          Effect.forkChild(
            wrapped.spawn(probeRequest(`launching_${String(index)}`)),
          ),
        );
        yield* TestClock.adjust("1 millis");
        const whileLaunching = unsettledProbePermits(databasePath);
        yield* Effect.forEach(launching, Fiber.interrupt, { discard: true });
        const afterInterrupted = unsettledProbePermits(databasePath);
        // Reads interrupted while they waited for a turn.
        base.current = "launch";
        const held = (yield* Ref.get(authorizedCalls)).length;
        yield* launchProbes(wrapped, "held", PROBE_SLOTS);
        const waiting = yield* Effect.forEach(
          Array.from({ length: 24 }, (_, index) => index),
          (index) =>
            Effect.forkChild(
              wrapped.spawn(probeRequest(`cut_${String(index)}`)),
            ),
        );
        yield* TestClock.adjust("1 second");
        yield* Effect.forEach(waiting, Fiber.interrupt, { discard: true });
        const heldUnsettled = unsettledProbePermits(databasePath);
        yield* settleProbes(authorizedCalls, held);
        const afterAll = unsettledProbePermits(databasePath);
        // Every turn and place is free again: 8 launch, 24 wait.
        yield* launchProbes(wrapped, "again", PROBE_SLOTS);
        const again = yield* Effect.forEach(
          Array.from({ length: 24 }, (_, index) => index),
          (index) =>
            Effect.forkChild(
              Effect.result(
                wrapped.spawn(probeRequest(`wait_${String(index)}`)),
              ),
            ),
        );
        yield* TestClock.adjust("1 millis");
        const stillWaiting = again.filter(
          (fiber) => fiber.pollUnsafe() === undefined,
        ).length;
        return {
          afterAll,
          afterInterrupted,
          afterRefused,
          heldUnsettled,
          refused,
          settledByBase,
          stillWaiting,
          whileLaunching,
        };
      }),
    );
    const notStartedCodes = eight.map(() => "transport_failed");
    expect(observed).toEqual({
      afterAll: 0,
      afterInterrupted: 0,
      afterRefused: 0,
      heldUnsettled: PROBE_SLOTS,
      refused: notStartedCodes,
      settledByBase: notStartedCodes,
      stillWaiting: 24,
      whileLaunching: PROBE_SLOTS,
    });
    expect(readAuthorizationState(databasePath)).toBe("active");
  });

  // A started permit may have a living tree: the base manager alone settles it.
  it("leaves a permit the base started to the base when the launch then fails unsettled: it still counts, and a ninth Session is refused", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const eight = Array.from({ length: PROBE_SLOTS }, (_, index) => index);
    const observed = await runProbeTurns(
      Effect.gen(function* () {
        const { authorizedCalls, wrapped } = yield* createWrappedManager(
          databasePath,
          (authorization) =>
            Effect.andThen(
              authorization?.codex?.onPreparedToStart(
                `tree_${authorization.codex.permitId}`,
              ) ?? Effect.void,
              Effect.fail(
                makeNodeRuntimeError(
                  "transport_failed",
                  "The launch failed after START.",
                ),
              ),
            ),
        );
        const failed = yield* Effect.forEach(eight, (index) =>
          Effect.result(
            wrapped.spawn(sessionRequest(`started_${String(index)}`)),
          ),
        );
        const ninth = yield* Effect.result(
          wrapped.spawn(sessionRequest("ninth")),
        );
        return {
          failed: failed.map((result) =>
            result._tag === "Failure" ? result.failure.code : "launched",
          ),
          launches: (yield* Ref.get(authorizedCalls)).length,
          ninth: ninth._tag === "Failure" ? ninth.failure.code : "launched",
          states: sessionPermitStates(databasePath),
        };
      }),
    );
    expect(observed).toEqual({
      failed: eight.map(() => "transport_failed"),
      launches: PROBE_SLOTS,
      ninth: "saturated",
      states: [{ count: PROBE_SLOTS, state: "started" }],
    });
  });
});

const maiaExecutable = "/opt/maia/bin/maia";

const maiaAgentPolicy = {
  adapterVersion: "maia-agent-rpc-v1",
  sandboxPolicyRevision: "d-447-maia-agent-read-v1",
  vouchPolicyRevision: "d-447-maia-agent-vouch-v1",
} as const;

const maiaAgentOwner = {
  commandId: "command_maia_agent_session",
  kind: "maia-agent-session",
  sessionId: "session_maia_agent",
  workspaceId: "workspace_maia_agent",
} as const;

const maiaAgentRequest = (
  overrides: Partial<ProcessResourceLaunchRequest> = {},
): ProcessResourceLaunchRequest => ({
  ...probeRequest("maia_agent"),
  arguments_: ["agent", "--rpc"],
  executable: maiaExecutable,
  owner: maiaAgentOwner,
  ...overrides,
});

const piExecutable = "/opt/pi/bin/pi";

const piPolicy = {
  adapterVersion: "pi-rpc-v1",
  sandboxPolicyRevision: "d-447-pi-read-v1",
  vouchPolicyRevision: "d-447-pi-vouch-v1",
} as const;

const piRequest = (): ProcessResourceLaunchRequest => ({
  ...probeRequest("pi"),
  arguments_: ["--mode", "rpc"],
  executable: piExecutable,
  owner: {
    commandId: "command_pi_session",
    kind: "pi-session",
    sessionId: "session_pi",
    workspaceId: "workspace_pi",
  },
});

const antigravityExecutable = "/opt/agy/bin/agy";

const antigravityPolicy = {
  adapterVersion: "acp-v1",
  sandboxPolicyRevision: "h4-antigravity-read-v1",
  vouchPolicyRevision: "h4-antigravity-vouch-v1",
} as const;

const antigravityRequest = (): ProcessResourceLaunchRequest => ({
  ...probeRequest("antigravity"),
  arguments_: ["acp"],
  executable: antigravityExecutable,
  owner: {
    commandId: "command_antigravity_session",
    kind: "antigravity-session",
    sessionId: "session_antigravity",
    workspaceId: "workspace_antigravity",
  },
});

const grokCliExecutable = "/opt/grok/bin/grok";

const grokCliPolicy = {
  adapterVersion: "acp-v1",
  sandboxPolicyRevision: "h4-grok-cli-read-v1",
  vouchPolicyRevision: "h4-grok-cli-vouch-v1",
} as const;

const grokCliRequest = (): ProcessResourceLaunchRequest => ({
  ...probeRequest("grok_cli"),
  arguments_: ["agent", "--no-leader", "stdio"],
  executable: grokCliExecutable,
  owner: {
    commandId: "command_grok_cli_session",
    kind: "grok-cli-session",
    sessionId: "session_grok_cli",
    workspaceId: "workspace_grok_cli",
  },
});

const PI_RPC_SEEDS = {
  antigravity: {
    executablePath: antigravityExecutable,
    ownerKinds: ["antigravity-session"],
    policy: antigravityPolicy,
    seed: "antigravity",
  },
  "grok-cli": {
    executablePath: grokCliExecutable,
    ownerKinds: ["grok-cli-session"],
    policy: grokCliPolicy,
    seed: "grok_cli",
  },
  "maia-agent": {
    executablePath: maiaExecutable,
    ownerKinds: ["maia-agent-session"],
    policy: maiaAgentPolicy,
    seed: "maia_agent",
  },
  pi: {
    executablePath: piExecutable,
    ownerKinds: ["pi-session"],
    policy: piPolicy,
    seed: "pi",
  },
} as const;

/** Adds an active authorization of a Pi RPC or ACP executor, beside the Codex one when the database holds it. */
const seedPiRpcAuthorization = (
  databasePath: string,
  integration: keyof typeof PI_RPC_SEEDS,
): void => {
  const { executablePath, ownerKinds, policy, seed } =
    PI_RPC_SEEDS[integration];
  const database = existsSync(databasePath)
    ? new DatabaseSync(databasePath)
    : makeMigratedTestDatabaseFile(databasePath, "2024-08-16T10:00:00.000Z");
  configureDatabase(database);
  createIntegrationPlan(database, {
    commandId: `command_plan_${seed}_seed`,
    integration,
    planId: `plan_${seed}_seed`,
    recordedAt: "2024-08-16T10:00:04.000Z",
    requestDigest: `digest_plan_${seed}_seed`,
    target: {
      ...policy,
      executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
      executablePath,
      executableSha256: "d".repeat(64),
      ownerKinds,
    },
  });
  applyIntegrationAuthorization(database, {
    commandId: `command_apply_${seed}_seed`,
    integration,
    planId: `plan_${seed}_seed`,
    policy,
    recordedAt: "2024-08-16T10:00:05.000Z",
    requestDigest: `digest_apply_${seed}_seed`,
  });
  database.close();
};

const seedMaiaAgentAuthorization = (databasePath: string): void => {
  seedPiRpcAuthorization(databasePath, "maia-agent");
};

/** Each launch's outcome through the wrapped manager, and the launches it authorized. */
const maiaAgentLaunches = (
  databasePath: string,
  requests: readonly ProcessResourceLaunchRequest[],
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { authorizedCalls, wrapped } =
          yield* createWrappedManager(databasePath);
        const outcomes = yield* Effect.forEach(requests, (request) =>
          Effect.result(wrapped.spawn(request)).pipe(
            Effect.map((outcome) => outcome._tag),
          ),
        );
        return { authorized: yield* Ref.get(authorizedCalls), outcomes };
      }),
    ),
  );

const permitState = (databasePath: string, permitId: string): string => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  const row = database
    .prepare(
      "SELECT state AS state FROM integration_authorization_permits WHERE permit_id = ?",
    )
    .get(permitId) as undefined | { readonly state: string };
  database.close();
  return row?.state ?? "missing";
};

/** The Codex callbacks of the last launch the base manager received. */
const codexLaunch = (calls: readonly AuthorizedCall[]) => {
  const authorization = calls.at(-1)?.authorization?.codex;
  if (authorization === undefined) {
    throw new Error("expected codex authorization");
  }
  return authorization;
};

const linuxTree = {
  kind: "linux_cgroup_parent",
  path: "/user.slice/user-1000.slice/maia.service",
} as const;

/** Each Session permit's state and recorded times, in issue order. */
const sessionPermitTimes = (databasePath: string) => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  const rows = database
    .prepare(
      `SELECT state, issued_at AS issuedAt, terminal_at AS terminalAt
       FROM integration_authorization_permits
       WHERE owner_kind = 'codex-session' ORDER BY issued_at_ms`,
    )
    .all();
  database.close();
  return rows.map((row) => ({ ...row }));
};

const clockAt = (iso: string) => TestClock.setTime(Date.parse(iso));

/**
 * The test clock with its wall-clock reads moved by `offset`, which the
 * test sets later; its monotonic clock and its sleeps stay the test clock's.
 */
const steppedWallClock = (offset: { millis: number }) =>
  TestClock.testClockWith((testClock) =>
    Effect.succeed({
      ...testClock,
      currentTimeMillis: Effect.sync(
        () => testClock.currentTimeMillisUnsafe() + offset.millis,
      ),
      currentTimeMillisUnsafe: () =>
        testClock.currentTimeMillisUnsafe() + offset.millis,
      currentTimeNanos: Effect.sync(
        () =>
          testClock.currentTimeNanosUnsafe() +
          BigInt(offset.millis) * 1_000_000n,
      ),
      currentTimeNanosUnsafe: () =>
        testClock.currentTimeNanosUnsafe() + BigInt(offset.millis) * 1_000_000n,
    }),
  );

describe("recovery of a started permit after a crash at the integration authorization manager", () => {
  it("counts the previous host's grace on the monotonic clock while the wall clock steps back", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const offset = { millis: 0 };
    const stepBackOnFirstCheck: ProcessTreeContainmentChecker = () =>
      Effect.sync(() => {
        offset.millis = -21 * 60_000;
        return "alive" as const;
      });
    const recovered = await runProbeTurns(
      Effect.gen(function* () {
        const crashed = yield* Scope.make();
        const before = yield* createWrappedManager(databasePath).pipe(
          Scope.provide(crashed),
        );
        yield* before.wrapped
          .spawn(sessionRequest("before-crash"))
          .pipe(Scope.provide(crashed));
        const launch = codexLaunch(yield* Ref.get(before.authorizedCalls));
        yield* launch.onPreparedToStart("process_before_crash", linuxTree);
        const clock = yield* steppedWallClock(offset);
        const restarted = yield* Scope.make();
        const restart = yield* createWrappedManager(
          databasePath,
          undefined,
          stepBackOnFirstCheck,
        ).pipe(
          Scope.provide(restarted),
          Effect.provideService(Clock.Clock, clock),
          Effect.forkDetach,
        );
        yield* Effect.forEach(
          Array.from({ length: 90 }),
          () => TestClock.adjust("100 millis"),
          { discard: true },
        );
        const permits = readCrashPermits(databasePath).permits;
        if (restart.pollUnsafe() === undefined) return permits;
        yield* Fiber.join(restart);
        yield* Scope.close(restarted, Exit.void);
        return permits;
      }),
    );
    expect(offset.millis).toBe(-21 * 60_000);
    expect(recovered).toEqual([
      {
        containment: "linux_cgroup_parent",
        reason: "cleanup_unknown",
        state: "terminal",
      },
    ]);
  });
});

describe("a Session launch at the integration authorization manager", () => {
  it("records where a started tree lives with its permit", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const permitId = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(sessionRequest("recorded"));
          const authorization = codexLaunch(yield* Ref.get(authorizedCalls));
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

  it("records the Effect clock's time, and refuses a START behind it for that launch alone", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const observed = await runProbeTurns(
      Effect.gen(function* () {
        yield* clockAt("2026-08-16T14:21:20.000Z");
        const { authorizedCalls, wrapped } =
          yield* createWrappedManager(databasePath);
        yield* wrapped.spawn(sessionRequest("ahead"));
        const ahead = codexLaunch(yield* Ref.get(authorizedCalls));
        yield* clockAt("2026-08-16T14:21:05.000Z");
        const behind = yield* Effect.result(
          ahead.onPreparedToStart("process_behind"),
        );
        yield* ahead.onLaunchFailed("failed");
        yield* clockAt("2026-08-16T14:21:30.000Z");
        const later = yield* Effect.result(
          wrapped.spawn(sessionRequest("later")),
        );
        return { behind, later: later._tag };
      }),
    );
    expect(observed).toMatchObject({
      behind: {
        _tag: "Failure",
        failure: { code: "storage_conflict", retryable: true },
      },
      later: "Success",
    });
    expect(sessionPermitTimes(databasePath)).toEqual([
      {
        issuedAt: "2026-08-16T14:21:20.000Z",
        state: "terminal",
        terminalAt: "2026-08-16T14:21:20.000Z",
      },
      {
        issuedAt: "2026-08-16T14:21:30.000Z",
        state: "dispatching",
        terminalAt: JSON.parse("null"),
      },
    ]);
  });

  it("settles the permit it issued when the dispatch that follows fails", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    const database = new DatabaseSync(databasePath);
    database.exec(`CREATE TRIGGER refuse_dispatch
      BEFORE UPDATE OF state ON integration_authorization_permits
      WHEN NEW.state = 'dispatching'
      BEGIN SELECT RAISE(ABORT, 'dispatch refused'); END;`);
    database.close();
    const launched = await runProbeTurns(
      Effect.gen(function* () {
        const { wrapped } = yield* createWrappedManager(databasePath);
        return yield* Effect.result(wrapped.spawn(sessionRequest("refused")));
      }),
    );
    expect(launched._tag).toBe("Failure");
    expect(sessionPermitStates(databasePath)).toEqual([
      { count: 1, state: "terminal" },
    ]);
  });
});

describe("maia-agent integration authorization manager (D-447)", () => {
  it("launches a maia-agent Session under its own active authorization and permit", async () => {
    const databasePath = await createDatabasePath();
    seedAuthorization(databasePath);
    seedMaiaAgentAuthorization(databasePath);
    const observed = await maiaAgentLaunches(databasePath, [
      maiaAgentRequest(),
    ]);
    const authorization = observed.authorized[0]?.authorization;

    expect(observed.outcomes).toEqual(["Success"]);
    expect(authorization?.codex).toBeUndefined();
    expect(authorization?.claudeCode).toBeUndefined();
    expect(authorization?.maiaAgent).toMatchObject({
      policy: maiaAgentPolicy,
      vouchTarget: {
        adapter: "maia-agent",
        executablePath: maiaExecutable,
        ownerKinds: ["maia-agent-session"],
        sha256: "d".repeat(64),
      },
    });
  });

  it("refuses a wrong owner kind, another integration's authorization and another executable", async () => {
    const codexOnly = await createDatabasePath();
    seedAuthorization(codexOnly);
    const databasePath = await createDatabasePath();
    seedMaiaAgentAuthorization(databasePath);
    const withoutOwn = await maiaAgentLaunches(codexOnly, [maiaAgentRequest()]);
    const mismatched = await maiaAgentLaunches(databasePath, [
      maiaAgentRequest({
        owner: { ...maiaAgentOwner, kind: "claude-code-session" },
      }),
      maiaAgentRequest({ owner: { ...maiaAgentOwner, kind: "codex-session" } }),
      maiaAgentRequest({ executable: executablePath }),
    ]);

    expect(withoutOwn.outcomes).toEqual(["Failure"]);
    expect(mismatched.outcomes).toEqual(["Failure", "Failure", "Failure"]);
    expect(withoutOwn.authorized.length + mismatched.authorized.length).toBe(0);
  });

  it("refuses START once the maia-agent permit has expired", async () => {
    const databasePath = await createDatabasePath();
    seedMaiaAgentAuthorization(databasePath);
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, wrapped } =
            yield* createWrappedManager(databasePath);
          yield* wrapped.spawn(maiaAgentRequest());
          const [call] = yield* Ref.get(authorizedCalls);
          const authorization = call?.authorization?.maiaAgent;
          if (authorization === undefined)
            throw new Error("expected maia-agent authorization");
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
            permit: permitState(databasePath, authorization.permitId),
          };
        }),
      ),
    );

    expect(observed.denied).toMatchObject({
      _tag: "Failure",
      failure: { code: "deadline_exceeded", retryable: true },
    });
    expect(observed.permit).toBe("dispatching");
  });
});

describe("pi integration authorization manager (D-447)", () => {
  it("launches a pi Session under its own authorization alone, never under the maia-agent one", async () => {
    const databasePath = await createDatabasePath();
    seedPiRpcAuthorization(databasePath, "pi");
    const maiaOnly = await createDatabasePath();
    seedMaiaAgentAuthorization(maiaOnly);
    const observed = await maiaAgentLaunches(databasePath, [piRequest()]);
    const refused = await maiaAgentLaunches(maiaOnly, [piRequest()]);

    expect(observed.outcomes).toEqual(["Success"]);
    expect(observed.authorized[0]?.authorization?.maiaAgent).toBeUndefined();
    expect(observed.authorized[0]?.authorization?.pi).toMatchObject({
      policy: piPolicy,
      vouchTarget: {
        adapter: "pi",
        executablePath: piExecutable,
        ownerKinds: ["pi-session"],
      },
    });
    expect(refused).toEqual({ authorized: [], outcomes: ["Failure"] });
  });
});

describe("antigravity integration authorization manager (H4)", () => {
  it("launches an antigravity Session under its own authorization alone, never under the pi one", async () => {
    const databasePath = await createDatabasePath();
    seedPiRpcAuthorization(databasePath, "antigravity");
    const piOnly = await createDatabasePath();
    seedPiRpcAuthorization(piOnly, "pi");
    const observed = await maiaAgentLaunches(databasePath, [
      antigravityRequest(),
    ]);
    const refused = await maiaAgentLaunches(piOnly, [antigravityRequest()]);

    expect(observed.outcomes).toEqual(["Success"]);
    expect(observed.authorized[0]?.authorization?.pi).toBeUndefined();
    expect(observed.authorized[0]?.authorization?.antigravity).toMatchObject({
      policy: antigravityPolicy,
      vouchTarget: {
        adapter: "antigravity",
        executablePath: antigravityExecutable,
        ownerKinds: ["antigravity-session"],
      },
    });
    expect(refused).toEqual({ authorized: [], outcomes: ["Failure"] });
  });
});

describe("grok-cli integration authorization manager (H4)", () => {
  it("launches a grok-cli Session under its own authorization alone, never under the antigravity one", async () => {
    const databasePath = await createDatabasePath();
    seedPiRpcAuthorization(databasePath, "grok-cli");
    const antigravityOnly = await createDatabasePath();
    seedPiRpcAuthorization(antigravityOnly, "antigravity");
    const observed = await maiaAgentLaunches(databasePath, [grokCliRequest()]);
    const refused = await maiaAgentLaunches(antigravityOnly, [
      grokCliRequest(),
    ]);

    expect(observed.outcomes).toEqual(["Success"]);
    expect(observed.authorized[0]?.authorization?.antigravity).toBeUndefined();
    expect(observed.authorized[0]?.authorization?.grokCli).toMatchObject({
      policy: grokCliPolicy,
      vouchTarget: {
        adapter: "grok-cli",
        executablePath: grokCliExecutable,
        ownerKinds: ["grok-cli-session"],
      },
    });
    expect(refused).toEqual({ authorized: [], outcomes: ["Failure"] });
  });
});

const claudeExecutable = "/state/integrations/claude-code/abc/claude";
const claudePolicy = {
  adapterVersion: "claude-agent-sdk-v1",
  sandboxPolicyRevision: "adr-009-claude-read-v1",
  vouchPolicyRevision: "adr-009-claude-vouch-v1",
} as const;
const claudeLoginOwner = {
  commandId: "connection.login.login_01",
  kind: "claude-code-login",
} as const;

/** A new account's `claude auth login`: a command owner and no Session. */
const claudeRequest = (
  owner: ProcessResourceLaunchRequest["owner"],
): ProcessResourceLaunchRequest => ({
  arguments_: ["auth", "login", "--claudeai"],
  environment: { ["LANG"]: "C" },
  executable: claudeExecutable,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 16,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner,
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/tmp",
});

const claudeSessionOwner = {
  commandId: "command_claude_session",
  kind: "claude-code-session",
  sessionId: "session_claude",
  workspaceId: "workspace_claude",
} as const;

/** A database whose Claude Code approval names these owners. */
const approveClaudeFor = async (
  ownerKinds: readonly ("claude-code-login" | "claude-code-session")[],
): Promise<string> => {
  const databasePath = await createDatabasePath();
  const database = makeMigratedTestDatabaseFile(
    databasePath,
    "2024-08-16T10:00:00.000Z",
  );
  createIntegrationPlan(database, {
    commandId: "command_plan_claude",
    integration: "claude-code",
    planId: "plan_claude",
    recordedAt: "2024-08-16T10:00:04.000Z",
    requestDigest: "digest_plan_claude",
    target: {
      ...claudePolicy,
      executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
      executablePath: claudeExecutable,
      executableSha256: "c".repeat(64),
      ownerKinds: [...ownerKinds],
    },
  });
  applyIntegrationAuthorization(database, {
    commandId: "command_apply_claude",
    integration: "claude-code",
    planId: "plan_claude",
    policy: claudePolicy,
    recordedAt: "2024-08-16T10:00:05.000Z",
    requestDigest: "digest_apply_claude",
  });
  database.close();
  return databasePath;
};

describe("a Claude Code sign-in at the integration authorization manager", () => {
  it("is refused by an approval from before the sign-in owner, which keeps its Sessions", async () => {
    const databasePath = await approveClaudeFor(["claude-code-session"]);
    // The helper launches any request through the wrapped manager.
    const observed = await maiaAgentLaunches(databasePath, [
      claudeRequest(claudeLoginOwner),
      claudeRequest(claudeSessionOwner),
    ]);

    expect(observed.outcomes).toEqual(["Failure", "Success"]);
    expect(
      observed.authorized.map(
        ({ authorization }) =>
          authorization?.claudeCode?.vouchTarget.ownerKinds,
      ),
    ).toEqual([["claude-code-session"]]);
  });

  it("is admitted by an approval that names the sign-in owner, with the approved binary's digest", async () => {
    const databasePath = await approveClaudeFor([
      "claude-code-login",
      "claude-code-session",
    ]);
    const observed = await maiaAgentLaunches(databasePath, [
      claudeRequest(claudeLoginOwner),
      claudeRequest({ kind: "claude-code-login" }),
    ]);

    expect(observed.outcomes).toEqual(["Success", "Failure"]);
    expect(observed.authorized).toHaveLength(1);
    expect(observed.authorized[0]?.authorization?.claudeCode).toMatchObject({
      policy: claudePolicy,
      vouchTarget: {
        adapter: "claude-code",
        executablePath: claudeExecutable,
        ownerKinds: ["claude-code-login", "claude-code-session"],
        sha256: "c".repeat(64),
      },
    });
  });
});

// A Node killed with its whole process group while a Codex Session idles,
// then started again: the cooperative Linux manager, a real agent process and
// a real database file. The restart proves the agent gone from the process
// record and the next Session runs with no step from a person.

/** An agent that answers each line it reads, as long as its input stays open. */
const AGENT_SCRIPT = `#!/bin/sh
while read -r line; do printf 'answer: %s\\n' "$line"; done
`;

const createCrashRoot = async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-crash-recovery-"));
  roots.push(root);
  const agentPath = join(root, "codex");
  await writeFile(agentPath, AGENT_SCRIPT);
  await chmod(agentPath, 0o755);
  const databasePath = join(root, "node.sqlite");
  const database = makeMigratedTestDatabaseFile(
    databasePath,
    "2024-08-16T10:00:00.000Z",
  );
  createCodexIntegrationPlan(database, {
    commandId: "command_plan_crash",
    planId: "plan_crash",
    recordedAt: "2024-08-16T10:00:01.000Z",
    requestDigest: "digest_plan_crash",
    target: {
      ...policy,
      executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
      executablePath: agentPath,
      executableSha256: "0123456789abcdef".repeat(4),
      ownerKinds: ["codex-probe", "codex-session"],
    },
  });
  applyCodexIntegrationAuthorization(database, {
    commandId: "command_apply_crash",
    planId: "plan_crash",
    policy,
    recordedAt: "2024-08-16T10:00:02.000Z",
    requestDigest: "digest_apply_crash",
  });
  database.close();
  return { agentPath, databasePath };
};

const agentSessionRequest = (
  agentPath: string,
  name: string,
): ProcessResourceLaunchRequest => ({
  arguments_: ["app-server"],
  environment: { ["LANG"]: "C", ["PATH"]: "/usr/bin:/bin" },
  executable: agentPath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner: {
    commandId: `command_session_${name}`,
    kind: "codex-session",
    sessionId: `session_${name}`,
    workspaceId: "workspace_01",
  },
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: tmpdir(),
});

/** The cooperative manager over the Node's authorization, as a Node composes it in a Linux test run. */
const startCooperativeNode = (databasePath: string) =>
  Effect.gen(function* () {
    const fixture = makeTestProcessResourceManager({
      authorizeRequest: (
        _request: ProcessResourceLaunchRequest,
        authorization?: ProcessLaunchAuthorization,
      ) =>
        authorization === undefined
          ? Effect.fail(
              makeNodeRuntimeError("transport_failed", "No authorization."),
            )
          : Effect.succeed(authorization),
      maximumActiveProcesses: 8,
      reportUnknownCleanup: true,
    });
    const manager = yield* withCodexIntegrationAuthorization({
      databasePath,
      enabled: true,
      manager: fixture.manager,
    });
    return { fixture, manager };
  });

/** Sends one turn and waits for the agent's answer. */
const sendTurn = (process_: ManagedOrdinaryProcess, text: string) =>
  Effect.gen(function* () {
    const input = process_.standardInput;
    if (input === undefined) return yield* Effect.die("No agent input.");
    yield* input.write(new TextEncoder().encode(`${text}\n`));
    return yield* process_.standardOutput.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runHead,
      Effect.map((line) => (line._tag === "Some" ? line.value : "")),
      Effect.timeout("10 seconds"),
    );
  });

const isAlive = (processId: number): boolean => {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Starts a Node that launches one Session and answers a turn, then leaves it
 * as SIGKILL leaves it: no finalizer runs, so the permit stays `started`.
 * Returns the agent's process ID.
 */
const crashAfterOneTurn = async (agentPath: string, databasePath: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const never = yield* Scope.make();
      const node = yield* startCooperativeNode(databasePath).pipe(
        Scope.provide(never),
      );
      const process_ = yield* node.manager
        .spawn(agentSessionRequest(agentPath, "before"))
        .pipe(Scope.provide(never));
      expect(process_.control).toBe("process");
      if (process_.control !== "process") return 0;
      expect(yield* sendTurn(process_, "first")).toBe("answer: first");
      const [child] = node.fixture.processes.values();
      return child?.pid ?? 0;
    }),
  );

const readCrashPermits = (databasePath: string) => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  const rows = database
    .prepare(
      `SELECT state, terminal_reason AS reason,
         json_extract(containment_json, '$.kind') AS containment
       FROM integration_authorization_permits ORDER BY rowid`,
    )
    .all()
    .map((row) => ({ ...row }));
  const authorization = database
    .prepare(
      `SELECT state FROM integration_authorization_revisions
       ORDER BY authorization_revision DESC LIMIT 1`,
    )
    .get();
  database.close();
  return { authorization: authorization?.state, permits: rows };
};

describe.runIf(process.platform === "linux")(
  "a Codex Session after its Node was killed with its process group",
  () => {
    it("proves the recorded agent gone on restart and answers the next turn with no step from a person", async () => {
      const { agentPath, databasePath } = await createCrashRoot();
      const agent = await crashAfterOneTurn(agentPath, databasePath);
      expect(agent).toBeGreaterThan(1);
      process.kill(-agent, "SIGKILL");

      const answer = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const node = yield* startCooperativeNode(databasePath);
            expect(readCrashPermits(databasePath)).toEqual({
              authorization: "active",
              permits: [
                {
                  containment: "linux_process_group",
                  reason: "failed",
                  state: "terminal",
                },
              ],
            });
            const process_ = yield* node.manager.spawn(
              agentSessionRequest(agentPath, "after"),
            );
            if (process_.control !== "process") return "";
            return yield* sendTurn(process_, "second");
          }),
        ),
      );
      expect(answer).toBe("answer: second");
    });

    it("keeps the approval fenced while the recorded agent still runs", async () => {
      const { agentPath, databasePath } = await createCrashRoot();
      const agent = await crashAfterOneTurn(agentPath, databasePath);
      expect(isAlive(agent)).toBe(true);
      try {
        await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const restart = yield* Effect.forkChild(
                startCooperativeNode(databasePath),
              );
              yield* TestClock.adjust("10 seconds");
              yield* Fiber.join(restart);
            }),
          ).pipe(Effect.provide(TestClock.layer())),
        );
        expect(readCrashPermits(databasePath)).toEqual({
          authorization: "cleanup_unknown",
          permits: [
            {
              containment: "linux_process_group",
              reason: "cleanup_unknown",
              state: "terminal",
            },
          ],
        });
      } finally {
        process.kill(-agent, "SIGKILL");
      }
    });
  },
);
