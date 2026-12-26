import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  DEFAULT_SESSION_GUARD_LIMITS,
  EXECUTOR_IDS,
  SESSION_SPAWN_WIDER_ERROR_CODE,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import type { ExecutorRuntimeService } from "../../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../../harness/registry/index.js";
import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import { readSessionLineage } from "../../../session-guard/index.js";
import { nodeDatabaseInternals } from "../../../storage/database/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import {
  grantConnectionToProject,
  grantTestConnection,
} from "../../../testing/connection-access.js";
import {
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../testing/database.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../../testing/executor-registry.js";
import { previewProofBinding } from "../../preview-proof/index.js";
import {
  createSessionRequest,
  executeSessionRequest,
} from "../requests/index.js";

import { spawnDigest } from "./delegate.js";

// Each test opens two Nodes on real SQLite, which a loaded host takes longer than the default 5 s to do.
vi.setConfig({ testTimeout: 30_000 });

const actorId = "actor_local_user";
const startedAt = Date.parse("2026-11-24T10:00:00.000Z");

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A spawn never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};
const registry = makeExecutorRegistry([
  testRegistration(EXECUTOR_IDS.codex, runtime),
  testRegistration(EXECUTOR_IDS.claudeCode, runtime),
]);
const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("unexpected inspection"),
  revalidate: () => Effect.void,
});

/** The gateway account each test Node also holds; a gateway serves any executor the request names. */
const GATEWAY_ID = "connection_gateway";

const seedGateway = (database: DatabaseSync, projectId: string): void => {
  database
    .prepare(
      `INSERT INTO connections(connection_id, name, executor, config_root_kind,
        config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
       VALUES (?, 'gateway', 'codex-cli', 'maia-managed', '/accounts/gateway', 'enabled', 4, 1, ?, ?)`,
    )
    .run(GATEWAY_ID, sessionTestRecordedAt, sessionTestRecordedAt);
  database
    .prepare(
      "INSERT INTO connection_gateways(connection_id, base_url, created_at) VALUES (?, 'https://gateway.example.com', ?)",
    )
    .run(GATEWAY_ID, sessionTestRecordedAt);
  grantTestConnection(database, GATEWAY_ID, { id: projectId, kind: "project" });
};

const openDatabase = (
  root: string,
  scope: { readonly projectId: string; readonly workspaceId: string },
) =>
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
      const seeded = new DatabaseSync(paths.databasePath);
      try {
        configureDatabase(seeded);
        applyMigrations(seeded, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
        seedSessionTestWorkspace(seeded, { ...scope, revision: 2n });
        seedSessionTestPrimaryCheckout(seeded, {
          path: `/workspace/${scope.workspaceId}`,
          workspaceId: scope.workspaceId,
        });
        seedGateway(seeded, scope.projectId);
      } finally {
        seeded.close();
      }
    });
    return yield* Effect.acquireRelease(
      nodeDatabaseInternals.acquireAtVersion(paths, LATEST_SCHEMA_VERSION),
      (database) => database.release.pipe(Effect.orDie),
    );
  });

type Account = {
  readonly executor: typeof EXECUTOR_IDS.claudeCode | typeof EXECUTOR_IDS.codex;
  readonly name: string;
  readonly root: "maia-managed" | "system-default";
};

/** One test Node: real SQLite under its own root, the two vendor executors, and its own accounts. */
const startNode = Effect.fn("startNode")(function* (
  label: string,
  options: { readonly hostAuthority: "disabled" | "enabled" },
) {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), `maia-spawn-${label}-`))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  );
  const scope = { projectId: "project_01", workspaceId: "workspace_01" };
  const database = yield* openDatabase(root, scope);
  const accounts = Effect.fn("account")(function* (account: Account) {
    const created = yield* database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: `command_${label}_${account.name}`,
        configRootKind: account.root,
        executor: account.executor,
        maxConcurrentSessions: 4,
        name: account.name,
      },
    });
    if (!("connection" in created))
      return yield* Effect.die("A connection was expected.");
    yield* grantConnectionToProject(database, {
      actorId,
      connectionId: created.connection.connectionId,
      projectId: scope.projectId,
    });
    return created.connection.connectionId;
  });
  const host = {
    claude: yield* accounts({
      executor: EXECUTOR_IDS.claudeCode,
      name: "claude-host",
      root: "system-default",
    }),
    codex: yield* accounts({
      executor: EXECUTOR_IDS.codex,
      name: "codex-host",
      root: "system-default",
    }),
  };
  const services = {
    adoptionGuard: () => Effect.void,
    database,
    executors: yield* registry,
    hostAuthority: options.hostAuthority,
    inspector,
    runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
  };
  return { database, host, root, services, workspaceId: scope.workspaceId };
});

type TestNode = Effect.Success<ReturnType<typeof startNode>>;

/** A parent Session on its own Node: Claude Code, with host authority and the permission mode given. */
const startParent = Effect.fn("startParent")(function* (
  node: TestNode,
  permission?: "bypassPermissions" | "default" | "plan",
) {
  const created = yield* executeSessionRequest(node.services, {
    method: "session.create",
    parameters: {
      commandId: "command_parent",
      connectionId: node.host.claude,
      expectedRevision: "0",
      hostAuthority: true,
      ...(permission === undefined ? {} : { permission }),
      workspaceId: node.workspaceId,
    },
  });
  if (created.method !== "session.create")
    return yield* Effect.die("A create result was expected.");
  return created.session;
});

/** The fixture: Node A runs the parent, Node B runs the child, and each Node holds no credential to the other. */
const fixture = Effect.gen(function* () {
  yield* TestClock.setTime(startedAt);
  const nodeA = yield* startNode("a", { hostAuthority: "enabled" });
  const nodeB = yield* startNode("b", { hostAuthority: "enabled" });
  const parent = yield* startParent(nodeA, "default");
  return { nodeA, nodeB, parent };
});

type Fixture = Effect.Success<typeof fixture>;

/** What the client read of a parent with no children yet, at the root. */
const rootStanding = {
  children: { live: 0, total: 0 },
  depth: 0,
  role: "worker",
} as const;

type Ask = {
  readonly commandId?: string;
  readonly hostAuthority?: true;
  readonly parent?: {
    readonly children: { readonly live: number; readonly total: number };
    readonly depth: number;
    readonly hostAuthority?: true;
    readonly permission?:
      "bypassPermissions" | "default" | "plan" | "untrusted";
    readonly role: "orchestrator" | "worker";
    readonly sessionId: string;
  };
  readonly permission?: "never" | "on-request" | "untrusted";
};

/** The grant of a parent as its own Node reads it. */
const hostParent = ({ parent }: Fixture) => ({
  ...rootStanding,
  hostAuthority: true as const,
  permission: "default" as const,
  sessionId: parent.id,
});

const childOf = (context: Fixture, ask: Ask = {}) => ({
  commandId: ask.commandId ?? "command_spawn",
  executor: EXECUTOR_IDS.codex,
  hostAuthority: true as const,
  parent: ask.parent ?? hostParent(context),
  permission: "untrusted" as const,
  workspaceId: context.nodeB.workspaceId,
  ...ask,
});

const preview = Effect.fn("spawnPreview")(function* (
  node: TestNode,
  parameters: ReturnType<typeof childOf>,
) {
  const result = yield* executeSessionRequest(node.services, {
    method: "session.spawn.preview",
    parameters,
  });
  if (result.method !== "session.spawn.preview")
    return yield* Effect.die("A preview was expected.");
  return result;
});

type Preview = Effect.Success<ReturnType<typeof preview>>;

const confirmation = ({ method: _method, ...minted }: Preview) => minted;

const confirm = (node: TestNode, parameters: ReturnType<typeof confirmation>) =>
  executeSessionRequest(node.services, {
    method: "session.spawn.confirm",
    parameters,
  });

const confirmed = Effect.fn("spawnConfirmed")(function* (
  node: TestNode,
  parameters: ReturnType<typeof confirmation>,
) {
  const result = yield* confirm(node, parameters);
  if (result.method !== "session.spawn.confirm")
    return yield* Effect.die("A confirm result was expected.");
  return result;
});

/** The role the Node reads for a Session from its lineage row. */
const roleOf = (node: TestNode, sessionId: string) =>
  Effect.sync(() => {
    const reader = new DatabaseSync(join(node.root, "maia.sqlite"), {
      readOnly: true,
    });
    try {
      return readSessionLineage(reader, sessionId).role;
    } finally {
      reader.close();
    }
  });

const sessionCount = (node: TestNode) =>
  node.database
    .listSessions({})
    .pipe(Effect.map((listed) => listed.items.length));

const childrenOf = (node: TestNode, parentSessionId: string) =>
  node.database
    .listSessions({ parentSessionId })
    .pipe(Effect.map((listed) => listed.items));

/** The children of a parent that still hold a runtime, as `session stop --children` lists them. */
const runningChildrenOf = (node: TestNode, parentSessionId: string) =>
  node.database
    .listSessions({
      parentSessionId,
      states: ["recovering", "running", "starting"],
    })
    .pipe(Effect.map((listed) => listed.items));

/** What the delegation table holds, read the way an operator reads the Node's own file. */
const delegations = (node: TestNode) =>
  Effect.sync(() => {
    const reader = new DatabaseSync(join(node.root, "maia.sqlite"), {
      readOnly: true,
    });
    try {
      return reader
        .prepare(
          `SELECT child_session_id AS childSessionId,
                  parent_session_id AS parentSessionId,
                  bound_host_authority AS boundHostAuthority,
                  bound_permission_mode AS boundPermission
             FROM session_delegations ORDER BY child_session_id`,
        )
        .all();
    } finally {
      reader.close();
    }
  });

it.effect("previews a spawn on the second Node and persists nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const minted = yield* preview(context.nodeB, childOf(context));

    expect(minted).toMatchObject({
      commandId: "command_spawn",
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      hostAuthority: true,
      method: "session.spawn.preview",
      parent: hostParent(context),
      permission: "untrusted",
      validUntil: "2026-11-24T10:00:30.000Z",
      workspaceId: context.nodeB.workspaceId,
    });
    expect(minted.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(minted.proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(yield* sessionCount(context.nodeB)).toBe(0);
    expect(yield* delegations(context.nodeB)).toEqual([]);
  }),
);

it.effect(
  "confirms a Codex child on the second Node under a create receipt that names the parent on the first",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const spawned = yield* confirmed(
        context.nodeB,
        confirmation(yield* preview(context.nodeB, childOf(context))),
      );

      expect(spawned).toMatchObject({
        delivery: "new",
        method: "session.spawn.confirm",
        parentSessionId: context.parent.id,
        receipt: {
          actorId,
          method: "session.create",
          target: { id: spawned.session.id, type: "session" },
        },
      });
      expect(spawned.session).toMatchObject({
        containment: "none",
        executor: { connectionId: context.nodeB.host.codex, kind: "codex-cli" },
        parentSessionId: context.parent.id,
        permission: "untrusted",
        workspaceId: context.nodeB.workspaceId,
      });
      expect(yield* delegations(context.nodeB)).toEqual([
        expect.objectContaining({
          boundHostAuthority: 1,
          boundPermission: "default",
          childSessionId: spawned.session.id,
          parentSessionId: context.parent.id,
        }),
      ]);
      expect(
        (yield* childrenOf(context.nodeB, context.parent.id)).map(
          ({ id }) => id,
        ),
      ).toEqual([spawned.session.id]);
      expect(yield* childrenOf(context.nodeA, context.parent.id)).toEqual([]);
      expect(yield* sessionCount(context.nodeA)).toBe(1);
    }),
);

it.effect(
  "confirms a sandboxed child on the gateway account the spawn names, not the vendor account the Node would pick",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const minted = yield* executeSessionRequest(context.nodeB.services, {
        method: "session.spawn.preview",
        parameters: {
          commandId: "command_spawn",
          connectionId: GATEWAY_ID,
          executor: EXECUTOR_IDS.codex,
          parent: { ...rootStanding, sessionId: context.parent.id },
          workspaceId: context.nodeB.workspaceId,
        },
      });
      if (minted.method !== "session.spawn.preview")
        return yield* Effect.die("A preview was expected.");

      const spawned = yield* confirmed(context.nodeB, confirmation(minted));

      expect(minted.connectionId).toBe(GATEWAY_ID);
      expect(spawned.session).toMatchObject({
        executor: { connectionId: GATEWAY_ID, kind: "codex-cli" },
        parentSessionId: context.parent.id,
      });
    }),
);

it.effect(
  "leaves 0 running children once the Node stops the child its parent delegated",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { session } = yield* confirmed(
        context.nodeB,
        confirmation(yield* preview(context.nodeB, childOf(context))),
      );
      const started = yield* executeSessionRequest(context.nodeB.services, {
        method: "session.start",
        parameters: {
          commandId: "command_start_child",
          expectedRevision: session.revision,
          sessionId: session.id,
        },
      });
      if (started.method !== "session.start")
        return yield* Effect.die("A start result was expected.");
      const running = yield* runningChildrenOf(
        context.nodeB,
        context.parent.id,
      );

      yield* executeSessionRequest(context.nodeB.services, {
        method: "session.stop",
        parameters: {
          commandId: "command_stop_child",
          expectedRevision: started.session.revision,
          sessionId: session.id,
        },
      });

      expect(running.map(({ id }) => id)).toEqual([session.id]);
      expect(
        yield* runningChildrenOf(context.nodeB, context.parent.id),
      ).toEqual([]);
      expect(yield* childrenOf(context.nodeB, context.parent.id)).toHaveLength(
        1,
      );
    }),
);

it.effect(
  "spawns a sandboxed child, which needs no host authority on either Node",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const sandboxed = {
        commandId: "command_spawn",
        executor: EXECUTOR_IDS.codex,
        parent: { ...rootStanding, sessionId: context.parent.id },
        workspaceId: context.nodeB.workspaceId,
      };
      const offB = {
        ...context.nodeB,
        services: {
          ...context.nodeB.services,
          hostAuthority: "disabled" as const,
        },
      };
      const minted = yield* executeSessionRequest(offB.services, {
        method: "session.spawn.preview",
        parameters: sandboxed,
      });
      if (minted.method !== "session.spawn.preview")
        return yield* Effect.die("A preview was expected.");

      const spawned = yield* confirmed(offB, confirmation(minted));

      expect(spawned.session).toMatchObject({
        parentSessionId: context.parent.id,
      });
      expect(spawned.session.containment).not.toBe("none");
      expect(spawned.session.permission).toBeUndefined();
    }),
);

it.effect(
  "replays a confirmed spawn after its preview expires and creates no second child",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const parameters = confirmation(
        yield* preview(context.nodeB, childOf(context)),
      );
      const first = yield* confirmed(context.nodeB, parameters);
      yield* TestClock.adjust("31 seconds");

      const retried = yield* confirmed(context.nodeB, parameters);

      expect(retried).toMatchObject({
        delivery: "duplicate",
        receipt: { receiptId: first.receipt.receiptId },
      });
      expect(retried.session.id).toBe(first.session.id);
      expect(yield* sessionCount(context.nodeB)).toBe(1);
      expect(yield* delegations(context.nodeB)).toHaveLength(1);
    }),
);

it.effect(
  "refuses a child with a wider permission mode than its parent at the preview and creates nothing",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const wider = [
        { permission: "never" as const },
        { permission: "on-request" as const },
      ];

      const refused = yield* Effect.forEach(wider, (ask) =>
        Effect.flip(
          Effect.suspend(() =>
            preview(
              context.nodeB,
              childOf(context, {
                ...ask,
                commandId: `command_${ask.permission}`,
              }),
            ),
          ),
        ),
      );

      expect(refused.map(({ code }) => code)).toEqual([
        SESSION_SPAWN_WIDER_ERROR_CODE,
        SESSION_SPAWN_WIDER_ERROR_CODE,
      ]);
      expect(refused[0]?.message).toContain("cannot hold more host authority");
      expect(yield* sessionCount(context.nodeB)).toBe(0);
    }),
);

it.effect(
  "refuses an unnamed permission under a named one, and host authority under a sandboxed parent",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const unnamed = {
        commandId: "command_unnamed",
        executor: EXECUTOR_IDS.codex,
        hostAuthority: true as const,
        parent: hostParent(context),
        workspaceId: context.nodeB.workspaceId,
      };
      const sandboxedParent = childOf(context, {
        parent: { ...rootStanding, sessionId: context.parent.id },
      });

      const refused = yield* Effect.all([
        Effect.flip(
          executeSessionRequest(context.nodeB.services, {
            method: "session.spawn.preview",
            parameters: unnamed,
          }),
        ),
        Effect.flip(preview(context.nodeB, sandboxedParent)),
      ]);

      expect(refused.map(({ code }) => code)).toEqual([
        SESSION_SPAWN_WIDER_ERROR_CODE,
        SESSION_SPAWN_WIDER_ERROR_CODE,
      ]);
      expect(yield* sessionCount(context.nodeB)).toBe(0);
    }),
);

it.effect(
  "refuses at the confirmation a wider child whose preview this Node sealed",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const wider = { ...childOf(context), permission: "never" as const };
      const validUntil = "2026-11-24T10:00:30.000Z";
      const inputDigest = spawnDigest(actorId, {
        ...wider,
        expectedRevision: "0",
      });
      const proof = context.nodeB.database.previewProofs.seal(
        previewProofBinding(inputDigest, validUntil),
      );

      const refused = yield* Effect.flip(
        confirm(context.nodeB, {
          ...wider,
          expectedRevision: "0",
          inputDigest,
          proof,
          validUntil,
        }),
      );

      expect(refused.code).toBe(SESSION_SPAWN_WIDER_ERROR_CODE);
      expect(yield* sessionCount(context.nodeB)).toBe(0);
    }),
);

it.effect(
  "refuses a confirmation that is not what this Node's preview minted",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const minted = confirmation(
        yield* preview(context.nodeB, childOf(context)),
      );
      const forged = [
        { ...minted, proof: "A".repeat(43) },
        { ...minted, inputDigest: "0".repeat(64) },
        { ...minted, validUntil: "2026-11-24T11:00:00.000Z" },
        { ...minted, commandId: "command_other" },
        { ...minted, workspaceId: "workspace_other" },
        { ...minted, permission: "on-request" as const },
        { ...minted, parent: { ...minted.parent, sessionId: "session_other" } },
        {
          ...minted,
          parent: {
            ...minted.parent,
            permission: "bypassPermissions" as const,
          },
        },
      ];

      const refused = yield* Effect.forEach(forged, (parameters) =>
        Effect.flip(confirm(context.nodeB, parameters)),
      );

      expect(refused.map(({ code }) => code)).toEqual(
        forged.map(() => "storage_conflict"),
      );
      expect(yield* sessionCount(context.nodeB)).toBe(0);
    }),
);

it.effect("refuses an expired preview and creates nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(
      yield* preview(context.nodeB, childOf(context)),
    );
    yield* TestClock.adjust("31 seconds");

    const refused = yield* Effect.flip(confirm(context.nodeB, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message:
        "The spawn confirmation no longer matches its preview or has expired.",
    });
    expect(yield* sessionCount(context.nodeB)).toBe(0);
  }),
);

it.effect(
  "refuses the same command under another parent instead of replaying the first child",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      yield* confirmed(
        context.nodeB,
        confirmation(yield* preview(context.nodeB, childOf(context))),
      );
      const other = childOf(context, {
        parent: { ...hostParent(context), sessionId: "session_other" },
      });

      const refused = yield* Effect.flip(
        Effect.flatMap(preview(context.nodeB, other), (minted) =>
          confirm(context.nodeB, confirmation(minted)),
        ),
      );

      expect(refused.code).toBe("storage_conflict");
      expect(yield* sessionCount(context.nodeB)).toBe(1);
    }),
);

it.effect(
  "refuses a host-authority child where the Node's owner has not enabled the mode, and an executor that cannot honor it",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const off = {
        ...context.nodeB.services,
        hostAuthority: "disabled" as const,
      };

      const disabled = yield* Effect.flip(
        executeSessionRequest(off, {
          method: "session.spawn.preview",
          parameters: childOf(context),
        }),
      );
      const unsupported = yield* Effect.flip(
        executeSessionRequest(context.nodeB.services, {
          method: "session.spawn.preview",
          parameters: { ...childOf(context), executor: "test-bare" },
        }),
      );

      expect(disabled.code).toBe("host_authority_disabled");
      expect(unsupported.code).toBe("command_not_implemented");
      expect(yield* sessionCount(context.nodeB)).toBe(0);
    }),
);

/** A claim of the widest parent, on a Node no client reaches: this Node cannot check it. */
const falseParent = {
  ...rootStanding,
  hostAuthority: true as const,
  permission: "bypassPermissions" as const,
  sessionId: `session_${"f".repeat(32)}`,
};

const hostCreate = (node: TestNode, commandId: string) =>
  executeSessionRequest(node.services, {
    method: "session.create",
    parameters: {
      commandId,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      hostAuthority: true,
      permission: "never",
      workspaceId: node.workspaceId,
    },
  });

it.effect(
  "a false parent claim yields a person no more than their own create with no parent: the same grant where host authority is on, the same refusal where it is off",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const ask = childOf(context, {
        parent: falseParent,
        permission: "never",
      });
      const claimed = yield* confirmed(
        context.nodeB,
        confirmation(yield* preview(context.nodeB, ask)),
      );
      const alone = yield* hostCreate(context.nodeB, "command_alone");
      if (alone.method !== "session.create")
        return yield* Effect.die("A create result was expected.");
      const held = (session: typeof claimed.session) =>
        Effect.map(roleOf(context.nodeB, session.id), (role) => ({
          containment: session.containment,
          executor: session.executor?.kind,
          permission: session.permission,
          role,
        }));

      expect(yield* held(claimed.session)).toEqual({
        containment: "none",
        executor: EXECUTOR_IDS.codex,
        permission: "never",
        role: "worker",
      });
      expect(yield* held(claimed.session)).toEqual(yield* held(alone.session));

      const off = {
        ...context.nodeB,
        services: {
          ...context.nodeB.services,
          hostAuthority: "disabled" as const,
        },
      };
      const refusedClaim = yield* Effect.flip(
        preview(off, { ...ask, commandId: "command_off" }),
      );
      const refusedAlone = yield* Effect.flip(
        hostCreate(off, "command_off_alone"),
      );
      expect([refusedClaim.code, refusedAlone.code]).toEqual([
        "host_authority_disabled",
        "host_authority_disabled",
      ]);
      // What the claim adds is limits: the Node refuses an orchestrator's child from another Node.
      const orchestrator = yield* Effect.flip(
        preview(context.nodeB, {
          ...ask,
          commandId: "command_orchestrator",
          parent: { ...falseParent, role: "orchestrator" },
        }),
      );
      expect(orchestrator.code).toBe("storage_conflict");
      expect(yield* sessionCount(context.nodeB)).toBe(2);
    }),
);

it.effect(
  "checks a parent held on the same Node against its record and refuses an ended one",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const local = yield* startParent(context.nodeB, "plan");
      const asked = (permission: "on-request" | "untrusted") =>
        childOf(context, {
          commandId: `command_${permission}`,
          parent: {
            ...rootStanding,
            hostAuthority: true,
            permission: "plan",
            sessionId: local.id,
          },
          permission,
        });
      const claimed = childOf(context, {
        commandId: "command_claim",
        parent: {
          ...rootStanding,
          hostAuthority: true,
          permission: "bypassPermissions",
          sessionId: local.id,
        },
      });

      const wider = yield* Effect.flip(
        executeSessionRequest(context.nodeB.services, {
          method: "session.spawn.preview",
          parameters: asked("untrusted"),
        }),
      );
      const lied = yield* Effect.flip(
        executeSessionRequest(context.nodeB.services, {
          method: "session.spawn.preview",
          parameters: claimed,
        }),
      );
      const started = yield* executeSessionRequest(context.nodeB.services, {
        method: "session.start",
        parameters: {
          commandId: "command_start_parent",
          expectedRevision: local.revision,
          sessionId: local.id,
        },
      });
      if (started.method !== "session.start")
        return yield* Effect.die("A start result was expected.");
      yield* executeSessionRequest(context.nodeB.services, {
        method: "session.stop",
        parameters: {
          commandId: "command_stop_parent",
          expectedRevision: started.session.revision,
          sessionId: local.id,
        },
      });
      const ended = yield* Effect.flip(
        executeSessionRequest(context.nodeB.services, {
          method: "session.spawn.preview",
          parameters: asked("untrusted"),
        }),
      );

      expect(wider.code).toBe(SESSION_SPAWN_WIDER_ERROR_CODE);
      expect(lied.code).toBe("storage_conflict");
      expect(ended).toMatchObject({
        code: "storage_conflict",
        message: "A Session that has ended cannot spawn children.",
      });
    }),
);

// CAP (D-320): the spawn caps, counted across both Nodes the way the CLI counts them.

type Grant = {
  readonly hostAuthority: true;
  readonly permission: "default" | "untrusted";
  readonly sessionId: string;
};

const capsShow = Effect.fn("capsShow")(function* (
  node: TestNode,
  sessionId: string,
) {
  const shown = yield* node.database.executeSpawnCapsRequest(actorId, {
    method: "session.spawn-caps.show",
    parameters: { sessionId },
  });
  if (shown.method !== "session.spawn-caps.show")
    return yield* Effect.die("A caps show was expected.");
  return shown;
});

/** What the CLI reads before a spawn on `on`: the parent's depth from the Node that holds it, its children on the other Node (D-329). */
const standingOf = Effect.fn("standingOf")(function* (
  context: Fixture,
  holder: TestNode,
  { on, sessionId }: { readonly on: TestNode; readonly sessionId: string },
) {
  const held = (yield* capsShow(holder, sessionId)).standing;
  const depth = held?.depth;
  const role = held?.role;
  if (depth === undefined || role === undefined)
    return yield* Effect.die("The holder should report a depth and a role.");
  const counts = yield* Effect.forEach(
    [context.nodeA, context.nodeB].filter((node) => node !== on),
    (node) => capsShow(node, sessionId),
  );
  const sum = (key: "live" | "total") =>
    counts.reduce(
      (total, shown) => total + (shown.standing?.children[key] ?? 0),
      0,
    );
  return {
    children: { live: sum("live"), total: sum("total") },
    depth,
    role,
  };
});

type Standing = Effect.Success<ReturnType<typeof standingOf>>;

/** The spawn request under `grant` with the standing the CLI read for it. */
const askUnder = (
  context: Fixture,
  grant: Grant,
  ask: { readonly commandId: string; readonly standing: Standing },
) =>
  childOf(context, {
    commandId: ask.commandId,
    parent: { ...grant, ...ask.standing },
  });

/** Spawns one child on `on` under the parent `holder` holds, after the CLI's cross-Node read. */
const spawnUnder = Effect.fn("spawnUnder")(function* (
  context: Fixture,
  parent: { readonly grant: Grant; readonly holder: TestNode },
  spawn: { readonly commandId: string; readonly on: TestNode },
) {
  const standing = yield* standingOf(context, parent.holder, {
    on: spawn.on,
    sessionId: parent.grant.sessionId,
  });
  const minted = yield* preview(
    spawn.on,
    askUnder(context, parent.grant, { commandId: spawn.commandId, standing }),
  );
  return (yield* confirmed(spawn.on, confirmation(minted))).session;
});

const childGrant = (sessionId: string): Grant => ({
  hostAuthority: true,
  permission: "untrusted",
  sessionId,
});

/** A person sets the caps on one Node: preview, then confirmation at revision 0. */
const setCaps = Effect.fn("setCaps")(function* (
  node: TestNode,
  caps: {
    readonly concurrency: number;
    readonly depth: number;
    readonly fanOut: number;
  },
) {
  const minted = yield* node.database.executeSpawnCapsRequest(actorId, {
    method: "session.spawn-caps.preview",
    parameters: { caps, commandId: "command_caps", expectedRevision: "0" },
  });
  if (minted.method !== "session.spawn-caps.preview")
    return yield* Effect.die("A caps preview was expected.");
  const { current: _current, method: _method, ...parameters } = minted;
  yield* node.database.executeSpawnCapsRequest(actorId, {
    method: "session.spawn-caps.confirm",
    parameters,
  });
});

const sealedConfirmation = (
  node: TestNode,
  parameters: ReturnType<typeof childOf>,
) => {
  const validUntil = "2026-11-24T10:00:30.000Z";
  const inputDigest = spawnDigest(actorId, {
    ...parameters,
    expectedRevision: "0",
  });
  return {
    ...parameters,
    expectedRevision: "0" as const,
    inputDigest,
    proof: node.database.previewProofs.seal(
      previewProofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
};

/** Starts a child, then stops it: it still counts for fan-out, no longer for concurrency. */
const stopChild = Effect.fn("stopChild")(function* (
  node: TestNode,
  child: { readonly id: string; readonly revision: string },
) {
  const started = yield* executeSessionRequest(node.services, {
    method: "session.start",
    parameters: {
      commandId: `command_start_${child.id}`,
      expectedRevision: child.revision,
      sessionId: child.id,
    },
  });
  if (started.method !== "session.start")
    return yield* Effect.die("A start result was expected.");
  yield* executeSessionRequest(node.services, {
    method: "session.stop",
    parameters: {
      commandId: `command_stop_${child.id}`,
      expectedRevision: started.session.revision,
      sessionId: child.id,
    },
  });
});

it.effect(
  "refuses the child past the depth cap of 3 on a chain that crosses both Nodes, naming the cap",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const root = { grant: hostParent(context), holder: context.nodeA };
      const first = yield* spawnUnder(context, root, {
        commandId: "command_d1",
        on: context.nodeB,
      });
      const second = yield* spawnUnder(
        context,
        { grant: childGrant(first.id), holder: context.nodeB },
        { commandId: "command_d2", on: context.nodeA },
      );
      const third = yield* spawnUnder(
        context,
        { grant: childGrant(second.id), holder: context.nodeA },
        { commandId: "command_d3", on: context.nodeB },
      );
      const deepest = { grant: childGrant(third.id), holder: context.nodeB };
      const standing = yield* standingOf(context, context.nodeB, {
        on: context.nodeA,
        sessionId: third.id,
      });

      const refused = yield* Effect.flip(
        preview(
          context.nodeA,
          askUnder(context, deepest.grant, {
            commandId: "command_d4",
            standing,
          }),
        ),
      );
      // The Node holding the parent counts its depth itself, whatever the claim says.
      const lied = yield* Effect.flip(
        preview(
          context.nodeB,
          askUnder(context, deepest.grant, {
            commandId: "command_d4",
            standing: { ...standing, depth: 0 },
          }),
        ),
      );

      expect(standing.depth).toBe(3);
      expect(refused).toMatchObject({
        code: "spawn_depth_exceeded",
        message: expect.stringContaining("depth cap is 3"),
      });
      expect(lied.code).toBe("spawn_depth_exceeded");
      expect(yield* sessionCount(context.nodeA)).toBe(2);
      expect(yield* sessionCount(context.nodeB)).toBe(2);
    }),
);

it.effect(
  "refuses the child past the fan-out cap, counting the parent's children on both Nodes",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      yield* setCaps(context.nodeB, { concurrency: 4, depth: 3, fanOut: 3 });
      const root = { grant: hostParent(context), holder: context.nodeA };
      yield* spawnUnder(context, root, {
        commandId: "command_f1",
        on: context.nodeA,
      });
      yield* spawnUnder(context, root, {
        commandId: "command_f2",
        on: context.nodeA,
      });
      yield* spawnUnder(context, root, {
        commandId: "command_f3",
        on: context.nodeB,
      });
      const standing = yield* standingOf(context, context.nodeA, {
        on: context.nodeB,
        sessionId: context.parent.id,
      });

      const refused = yield* Effect.flip(
        preview(
          context.nodeB,
          askUnder(context, root.grant, { commandId: "command_f4", standing }),
        ),
      );
      const atConfirm = yield* Effect.flip(
        confirm(
          context.nodeB,
          sealedConfirmation(
            context.nodeB,
            askUnder(context, root.grant, {
              commandId: "command_f4",
              standing,
            }),
          ),
        ),
      );

      expect(standing.children).toEqual({ live: 2, total: 2 });
      expect(yield* childrenOf(context.nodeB, context.parent.id)).toHaveLength(
        1,
      );
      expect(refused).toMatchObject({
        code: "spawn_fan_out_exceeded",
        message: expect.stringContaining("fan-out cap is 3"),
        retryable: false,
      });
      expect(atConfirm.code).toBe("spawn_fan_out_exceeded");
      expect(yield* sessionCount(context.nodeB)).toBe(1);
    }),
);

it.effect(
  "refuses at the confirmation a child whose slot another took since its preview",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      yield* setCaps(context.nodeB, { concurrency: 4, depth: 3, fanOut: 2 });
      const root = { grant: hostParent(context), holder: context.nodeA };
      yield* spawnUnder(context, root, {
        commandId: "command_s1",
        on: context.nodeB,
      });
      const standing = yield* standingOf(context, context.nodeA, {
        on: context.nodeB,
        sessionId: context.parent.id,
      });
      const late = yield* preview(
        context.nodeB,
        askUnder(context, root.grant, { commandId: "command_late", standing }),
      );
      yield* spawnUnder(context, root, {
        commandId: "command_s2",
        on: context.nodeB,
      });

      const refused = yield* Effect.flip(
        confirm(context.nodeB, confirmation(late)),
      );

      expect(refused.code).toBe("spawn_fan_out_exceeded");
      expect(yield* childrenOf(context.nodeB, context.parent.id)).toHaveLength(
        2,
      );
    }),
);

it.effect(
  "refuses the child past the concurrency cap of 4 live children across both Nodes, and admits it once one ends",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const root = { grant: hostParent(context), holder: context.nodeA };
      const first = yield* spawnUnder(context, root, {
        commandId: "command_c1",
        on: context.nodeA,
      });
      yield* spawnUnder(context, root, {
        commandId: "command_c2",
        on: context.nodeA,
      });
      yield* spawnUnder(context, root, {
        commandId: "command_c3",
        on: context.nodeB,
      });
      yield* spawnUnder(context, root, {
        commandId: "command_c4",
        on: context.nodeB,
      });
      const full = yield* standingOf(context, context.nodeA, {
        on: context.nodeB,
        sessionId: context.parent.id,
      });

      const refused = yield* Effect.flip(
        preview(
          context.nodeB,
          askUnder(context, root.grant, {
            commandId: "command_c5",
            standing: full,
          }),
        ),
      );
      const atConfirm = yield* Effect.flip(
        confirm(
          context.nodeB,
          sealedConfirmation(
            context.nodeB,
            askUnder(context, root.grant, {
              commandId: "command_c5",
              standing: full,
            }),
          ),
        ),
      );
      yield* stopChild(context.nodeA, first);
      const fifth = yield* spawnUnder(context, root, {
        commandId: "command_c5",
        on: context.nodeB,
      });

      expect(full.children).toEqual({ live: 2, total: 2 });
      expect(refused).toMatchObject({
        code: "spawn_concurrency_exceeded",
        message: expect.stringContaining("concurrency cap is 4"),
        retryable: true,
      });
      expect(atConfirm.code).toBe("spawn_concurrency_exceeded");
      expect(fifth.parentSessionId).toBe(context.parent.id);
    }),
);

/** Resumes a stopped child on `on` at its current revision, with the claim the CLI reads: the parent's children on the other Node (D-336). */
const resumeChild = Effect.fn("resumeChild")(function* (
  on: TestNode,
  child: { readonly id: string },
  parent?: {
    readonly children: Standing["children"];
    readonly sessionId: string;
  },
) {
  const { session } = yield* on.database.showSession(child.id);
  return yield* executeSessionRequest(on.services, {
    method: "session.resume",
    parameters: {
      commandId: `command_resume_${child.id}`,
      expectedRevision: session.revision,
      sessionId: child.id,
      ...(parent === undefined ? {} : { parent }),
    },
  });
});

/** The claim a resume on `on` carries: the parent's children on the other Node, read now. */
const resumeClaim = Effect.fn("resumeClaim")(function* (
  context: Fixture,
  on: TestNode,
) {
  const { children } = yield* standingOf(context, context.nodeA, {
    on,
    sessionId: context.parent.id,
  });
  return { children, sessionId: context.parent.id };
});

const stateOf = (node: TestNode, sessionId: string) =>
  node.database
    .showSession(sessionId)
    .pipe(Effect.map(({ session }) => session.state));

it.effect(
  "refuses the resume of a stopped child whose slot a fifth child took, naming the concurrency cap (D-336)",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const root = { grant: hostParent(context), holder: context.nodeA };
      const spawned = yield* Effect.forEach([1, 2, 3, 4], (index) =>
        spawnUnder(context, root, {
          commandId: `command_r${String(index)}`,
          on: context.nodeB,
        }),
      );
      const first = spawned[0];
      if (first === undefined)
        return yield* Effect.die("A child was expected.");
      yield* stopChild(context.nodeB, first);
      yield* spawnUnder(context, root, {
        commandId: "command_r5",
        on: context.nodeB,
      });

      const refused = yield* Effect.flip(
        resumeChild(
          context.nodeB,
          first,
          yield* resumeClaim(context, context.nodeB),
        ),
      );
      const live = (yield* capsShow(context.nodeB, context.parent.id)).standing
        ?.children.live;
      const second = spawned[1];
      if (second === undefined)
        return yield* Effect.die("A child was expected.");
      yield* stopChild(context.nodeB, second);
      const resumed = yield* resumeChild(
        context.nodeB,
        first,
        yield* resumeClaim(context, context.nodeB),
      );

      expect(refused).toMatchObject({
        code: "spawn_concurrency_exceeded",
        message:
          "The spawn concurrency cap is 4 live children per parent Session, and this Session has 4.",
        retryable: true,
      });
      expect(live).toBe(4);
      expect(resumed.method).toBe("session.resume");
      expect(yield* stateOf(context.nodeB, first.id)).not.toBe("stopped");
    }),
);

/** Marks a stopped child failed: the state a failed launch or a lost runtime leaves. */
const failChild = (node: TestNode, child: { readonly id: string }) =>
  Effect.sync(() => {
    const writer = new DatabaseSync(join(node.root, "maia.sqlite"));
    try {
      writer
        .prepare("UPDATE sessions SET state = 'failed' WHERE session_id = ?")
        .run(child.id);
    } finally {
      writer.close();
    }
  });

it.effect(
  "refuses the resume of a failed child whose slot a fifth child took, naming the concurrency cap (D-336)",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const root = { grant: hostParent(context), holder: context.nodeA };
      const spawned = yield* Effect.forEach([1, 2, 3, 4], (index) =>
        spawnUnder(context, root, {
          commandId: `command_f${String(index)}`,
          on: context.nodeB,
        }),
      );
      const first = spawned[0];
      if (first === undefined)
        return yield* Effect.die("A child was expected.");
      yield* stopChild(context.nodeB, first);
      yield* failChild(context.nodeB, first);
      yield* spawnUnder(context, root, {
        commandId: "command_f5",
        on: context.nodeB,
      });

      const refused = yield* Effect.flip(
        resumeChild(
          context.nodeB,
          first,
          yield* resumeClaim(context, context.nodeB),
        ),
      );

      expect(refused).toMatchObject({
        code: "spawn_concurrency_exceeded",
        message:
          "The spawn concurrency cap is 4 live children per parent Session, and this Session has 4.",
        retryable: true,
      });
      expect(yield* stateOf(context.nodeB, first.id)).toBe("failed");
    }),
);

it.effect(
  "counts the live children on the other Node at a resume, and refuses a child's resume that carries no claim or another parent's (D-336)",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const root = { grant: hostParent(context), holder: context.nodeA };
      yield* Effect.forEach([1, 2, 3], (index) =>
        spawnUnder(context, root, {
          commandId: `command_x${String(index)}`,
          on: context.nodeA,
        }),
      );
      const onB = yield* spawnUnder(context, root, {
        commandId: "command_x4",
        on: context.nodeB,
      });
      yield* stopChild(context.nodeB, onB);
      yield* spawnUnder(context, root, {
        commandId: "command_x5",
        on: context.nodeB,
      });
      const claim = yield* resumeClaim(context, context.nodeB);

      const counted = yield* Effect.flip(
        resumeChild(context.nodeB, onB, claim),
      );
      const unclaimed = yield* Effect.flip(resumeChild(context.nodeB, onB));
      const otherParent = yield* Effect.flip(
        resumeChild(context.nodeB, onB, {
          children: { live: 0, total: 0 },
          sessionId: onB.id,
        }),
      );

      expect(claim.children).toEqual({ live: 3, total: 3 });
      expect(counted).toMatchObject({
        code: "spawn_concurrency_exceeded",
        message: expect.stringContaining("this Session has 4"),
      });
      [unclaimed, otherParent].forEach((error) => {
        expect(error).toMatchObject({
          code: "storage_conflict",
          message: expect.stringContaining(
            `a child of Session ${context.parent.id}`,
          ),
        });
      });
      expect(yield* stateOf(context.nodeB, onB.id)).toBe("stopped");
    }),
);

/**
 * Two previews on Node B for one slot, both read while Node A holds some of
 * the parent's children and B holds one, confirmed one after the other: B
 * adds its own count to the claim, so it refuses the second (D-329).
 */
const raceOnB = Effect.fn("raceOnB")(function* (
  context: Fixture,
  onA: readonly ("live" | "stopped")[],
) {
  const root = { grant: hostParent(context), holder: context.nodeA };
  yield* Effect.forEach(onA, (state, index) =>
    Effect.flatMap(
      spawnUnder(context, root, {
        commandId: `command_a${String(index)}`,
        on: context.nodeA,
      }),
      (child) =>
        state === "stopped" ? stopChild(context.nodeA, child) : Effect.void,
    ),
  );
  yield* spawnUnder(context, root, {
    commandId: "command_b0",
    on: context.nodeB,
  });
  const standing = yield* standingOf(context, context.nodeA, {
    on: context.nodeB,
    sessionId: context.parent.id,
  });
  const one = yield* preview(
    context.nodeB,
    askUnder(context, root.grant, { commandId: "command_race1", standing }),
  );
  const two = yield* preview(
    context.nodeB,
    askUnder(context, root.grant, { commandId: "command_race2", standing }),
  );
  yield* confirmed(context.nodeB, confirmation(one));
  const refused = yield* Effect.flip(confirm(context.nodeB, confirmation(two)));
  return { refused, standing };
});

it.effect(
  "refuses the second of two sequential confirmations on one Node at the concurrency cap, with the parent's children split over both Nodes",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      // Node A: two live children and one stopped; Node B: one live. Cap 4 live.
      const { refused, standing } = yield* raceOnB(context, [
        "live",
        "live",
        "stopped",
      ]);

      expect(standing.children).toEqual({ live: 2, total: 3 });
      expect(refused).toMatchObject({
        code: "spawn_concurrency_exceeded",
        message: expect.stringContaining("this Session has 4"),
        retryable: true,
      });
      expect(yield* childrenOf(context.nodeB, context.parent.id)).toHaveLength(
        2,
      );
    }),
);

it.effect(
  "refuses the second of two sequential confirmations on one Node at the fan-out cap, with the parent's children split over both Nodes",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      yield* setCaps(context.nodeB, { concurrency: 4, depth: 3, fanOut: 4 });
      // Node A: one live child and one stopped; Node B: one live. Cap 4 in any state.
      const { refused, standing } = yield* raceOnB(context, [
        "live",
        "stopped",
      ]);

      expect(standing.children).toEqual({ live: 1, total: 2 });
      expect(refused).toMatchObject({
        code: "spawn_fan_out_exceeded",
        message: expect.stringContaining("this Session has 4"),
        retryable: false,
      });
      expect(yield* childrenOf(context.nodeB, context.parent.id)).toHaveLength(
        2,
      );
    }),
);

it.effect(
  "records the depth of a delegated child, and a raised cap admits it",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      yield* setCaps(context.nodeB, { concurrency: 4, depth: 4, fanOut: 8 });
      const root = { grant: hostParent(context), holder: context.nodeA };
      const standing = yield* standingOf(context, context.nodeA, {
        on: context.nodeB,
        sessionId: context.parent.id,
      });
      const deep = yield* confirmed(
        context.nodeB,
        confirmation(
          yield* preview(
            context.nodeB,
            askUnder(context, root.grant, {
              commandId: "command_deep",
              standing: { ...standing, depth: 3 },
            }),
          ),
        ),
      );

      expect(
        (yield* capsShow(context.nodeB, deep.session.id)).standing?.depth,
      ).toBe(4);
      expect(
        (yield* capsShow(context.nodeB, deep.session.id)).caps,
      ).toMatchObject({
        caps: { depth: 4 },
        revision: "1",
        source: "node",
      });
    }),
);

// D-346: an orchestrator's children all live on its own Node, so its Session path counts every one.

/** A top-level orchestrator on `node`, whose Project lets a Session's credential create children (D-151). */
const startOrchestrator = Effect.fn("startOrchestrator")(function* (
  node: TestNode,
) {
  const guard = {
    commandId: "command_guard",
    expectedRevision: "0",
    limits: { ...DEFAULT_SESSION_GUARD_LIMITS, maxDepth: 2 },
    projectId: "project_01",
  };
  const previewed = yield* node.database.previewProjectGuard({
    actorId,
    parameters: guard,
  });
  yield* node.database.confirmProjectGuard({
    actorId,
    parameters: {
      ...guard,
      inputDigest: previewed.inputDigest,
      proof: previewed.proof,
    },
  });
  const created = yield* executeSessionRequest(node.services, {
    method: "session.create",
    parameters: {
      commandId: "command_orchestrator",
      expectedRevision: "0",
      labels: { owner: "lead" },
      role: "orchestrator",
      workspaceId: node.workspaceId,
    },
  });
  if (created.method !== "session.create")
    return yield* Effect.die("A create result was expected.");
  return created.session;
});

/** A child the orchestrator's own credential creates on its Node. */
const sessionChild = (node: TestNode, parentSessionId: string, index: number) =>
  createSessionRequest(
    node.services,
    {
      method: "session.create",
      parameters: {
        commandId: `command_session_child_${String(index)}`,
        expectedRevision: "0",
        workspaceId: node.workspaceId,
      },
    },
    { actorId: `actor_${parentSessionId}`, parentSessionId },
  );

/** A sandboxed child of `parent` on `on`, with the standing the CLI read. */
const sandboxedUnder = (
  on: TestNode,
  parent: Standing & { readonly sessionId: string },
  commandId: string,
) => ({
  commandId,
  executor: EXECUTOR_IDS.codex,
  parent,
  workspaceId: on.workspaceId,
});

it.effect(
  "refuses a delegation under an orchestrator on another Node, then stops its Session path at the concurrency cap (D-346)",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { nodeA, nodeB } = context;
      const lead = yield* startOrchestrator(nodeA);
      yield* sessionChild(nodeA, lead.id, 1);
      yield* sessionChild(nodeA, lead.id, 2);
      const standing = yield* standingOf(context, nodeA, {
        on: nodeB,
        sessionId: lead.id,
      });
      expect(standing).toEqual({
        children: { live: 2, total: 2 },
        depth: 0,
        role: "orchestrator",
      });
      const away = sandboxedUnder(
        nodeB,
        { ...standing, sessionId: lead.id },
        "command_away",
      );
      const refusedPreview = yield* executeSessionRequest(nodeB.services, {
        method: "session.spawn.preview",
        parameters: away,
      }).pipe(Effect.flip);
      expect(refusedPreview.code).toBe("storage_conflict");
      expect(refusedPreview.message).toMatch(
        /orchestrator on another Node.*spawn the child on the parent's Node/u,
      );
      // A sealed confirmation fails closed in the create transaction too.
      const validUntil = "2026-11-24T10:00:30.000Z";
      const inputDigest = spawnDigest(actorId, {
        ...away,
        expectedRevision: "0",
      });
      const refusedConfirm = yield* executeSessionRequest(nodeB.services, {
        method: "session.spawn.confirm",
        parameters: {
          ...away,
          expectedRevision: "0",
          inputDigest,
          proof: nodeB.database.previewProofs.seal(
            previewProofBinding(inputDigest, validUntil),
          ),
          validUntil,
        },
      }).pipe(Effect.flip);
      expect(refusedConfirm.code).toBe("storage_conflict");
      expect((yield* capsShow(nodeB, lead.id)).standing?.children).toEqual({
        live: 0,
        total: 0,
      });
      // The orchestrator's own Node admits a delegation, which counts.
      const home = yield* standingOf(context, nodeA, {
        on: nodeA,
        sessionId: lead.id,
      });
      const minted = yield* executeSessionRequest(nodeA.services, {
        method: "session.spawn.preview",
        parameters: sandboxedUnder(
          nodeA,
          { ...home, sessionId: lead.id },
          "command_home",
        ),
      });
      if (minted.method !== "session.spawn.preview")
        return yield* Effect.die("A preview was expected.");
      const spawned = yield* confirmed(nodeA, confirmation(minted));
      // A spawn takes no role, so the orchestrator's spawned child is a worker.
      expect(yield* roleOf(nodeA, spawned.session.id)).toBe("worker");
      yield* sessionChild(nodeA, lead.id, 3);
      const refused = yield* sessionChild(nodeA, lead.id, 4).pipe(Effect.flip);
      expect(refused.code).toBe("spawn_concurrency_exceeded");
      expect(refused.message).toMatch(
        /concurrency cap is 4 live children per parent Session, and this Session has 4/u,
      );
    }).pipe(Effect.scoped),
);
