import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { EXECUTOR_IDS, SESSION_SPAWN_WIDER_ERROR_CODE } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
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
  testRegistration,
} from "../../testing/executor-registry.js";
import { previewProofBinding } from "../preview-proof/index.js";

import { spawnDigest } from "./delegate.js";
import { executeSessionRequest } from "./requests.js";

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

type Ask = {
  readonly commandId?: string;
  readonly hostAuthority?: true;
  readonly parent?: {
    readonly hostAuthority?: true;
    readonly permission?: "bypassPermissions" | "default" | "plan";
    readonly sessionId: string;
  };
  readonly permission?: "never" | "on-request" | "untrusted";
};

/** The grant of a parent as its own Node reads it. */
const hostParent = ({ parent }: Fixture) => ({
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
        parent: { sessionId: context.parent.id },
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
        parent: { sessionId: context.parent.id },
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
            hostAuthority: true,
            permission: "plan",
            sessionId: local.id,
          },
          permission,
        });
      const claimed = childOf(context, {
        commandId: "command_claim",
        parent: {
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
