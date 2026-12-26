import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  EXECUTOR_IDS,
  projectListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { Clock, Effect, FileSystem } from "effect";
import { expect } from "vitest";

import type { MakeExecutorRuntimes } from "../../application/index.js";
import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
} from "../../testing/built-interaction.js";
import { makeFakeExecutorRuntimes } from "../../testing/executors/index.js";
import {
  grantToProject,
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/fake-runtimes/index.js";

// H6-CLI: the built CLI on two test Nodes. Node A runs the stock fake
// executors and holds two accounts of one of them. Node B also declares an
// executor with no turn start, which no Session can switch to. Each Node keeps
// its own state under its own root.

/** An executor that declares nothing, so a Session cannot fork onto it. */
const BARE_EXECUTOR = "test-bare";
const SECOND_ACCOUNT = "codex-2";
const ONE_HOUR_MS = 3_600_000;

const bareRuntime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A refused switch never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};

/** The stock fake executors and the bare one. */
const withBareExecutor: MakeExecutorRuntimes = (admission, services) =>
  Effect.map(makeFakeExecutorRuntimes(admission, services), (registrations) => [
    ...registrations,
    testRegistration(BARE_EXECUTOR, bareRuntime, {}),
  ]);

type Account = {
  readonly connection: {
    readonly connectionId: string;
    readonly name: string;
    readonly usage?: unknown;
  };
  readonly login: string;
  readonly usageState: string;
};
type Listed = {
  readonly executors: readonly {
    readonly capabilities: readonly string[];
    readonly connections: readonly Account[];
    readonly executor: string;
  }[];
};
type Created = { readonly sessionId: string; readonly state: string };
type Preview = {
  readonly path: string;
  readonly sessionId: string;
  readonly target: { readonly connectionId?: string };
};
type Switched = {
  readonly connectionId?: string;
  readonly executor?: string;
  readonly receiptId: string;
  readonly sessionId: string;
  readonly sourceSessionId: string;
};

const cli = (root: string, argv: readonly string[], input?: unknown) =>
  Effect.map(runInteractionTestCli(root, argv, input), (output) => {
    expect(output.stderr, argv.join(" ")).toBe("");
    return interactionCliResult(output);
  });

const listed = (root: string) =>
  Effect.map(cli(root, ["executors", "list"]), (result) => result as Listed);

const executorIds = (list: Listed) =>
  list.executors.map(({ executor }) => executor);

const accountNamed = (list: Listed, executor: string, name: string) => {
  const found = list.executors
    .find((entry) => entry.executor === executor)
    ?.connections.find((account) => account.connection.name === name);
  if (found === undefined) throw new Error(`No ${name} on ${executor}.`);
  return found;
};

const projectAndWorkspace = (root: string) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      yield* cli(root, ["project", "list"]),
    ).items;
    if (project === undefined) return yield* Effect.die("No Project.");
    const [workspace] = workspaceListResultSchema.parse(
      yield* cli(root, ["workspace", "list", "--project", project.id]),
    ).items;
    if (workspace === undefined) return yield* Effect.die("No Workspace.");
    return { projectId: project.id, workspaceId: workspace.id };
  });

/** A Node as a person sets it up: the repository, a codex and a claude account, and a second codex account. */
const startNode = (prefix: string, executors?: MakeExecutorRuntimes) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix,
    });
    yield* startFakeExecutorNode(root, executors);
    yield* setUpAsPerson(root, 4);
    const { projectId, workspaceId } = yield* projectAndWorkspace(root);
    yield* cli(root, [
      "connection",
      "create",
      "--name",
      SECOND_ACCOUNT,
      "--harness",
      EXECUTOR_IDS.codex,
      "--root",
      "maia-managed",
      "--max-sessions",
      "4",
    ]);
    yield* grantToProject(root, projectId, SECOND_ACCOUNT);
    return { root, workspaceId };
  });

/**
 * Stores a reading the way a vendor probe leaves it. The fake executors have
 * no vendor account to read, so the test writes what the Node would record.
 */
const recordReading = (
  root: string,
  {
    checkedAtMs,
    connectionId,
    usedPercent,
  }: {
    readonly checkedAtMs: number;
    readonly connectionId: string;
    readonly usedPercent: number;
  },
) =>
  Effect.sync(() => {
    const { runtimeDirectory } = resolveCurrentLocalNodeProfileLocation({
      profile: interactionTestProfile,
      runtimeRootOverride: root,
    });
    const checkedAt = new Date(checkedAtMs).toISOString();
    const usage = {
      checkedAt,
      windows: [
        { id: "five_hour", kind: "session", usedPercent, windowMinutes: 300 },
      ],
    };
    const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"));
    try {
      database
        .prepare(
          `INSERT INTO connection_usage(connection_id, checked_at, usage_json)
           VALUES (?, ?, ?)
           ON CONFLICT(connection_id) DO UPDATE SET
             checked_at = excluded.checked_at, usage_json = excluded.usage_json`,
        )
        .run(connectionId, checkedAt, JSON.stringify(usage));
    } finally {
      database.close();
    }
  });

const createOn = (root: string, workspaceId: string, connectionId: string) =>
  Effect.map(
    cli(root, [
      "session",
      "create",
      "--workspace",
      workspaceId,
      "--connection",
      connectionId,
      "--harness",
      EXECUTOR_IDS.codex,
    ]),
    (result) => result as Created,
  );

const sessionCount = (root: string) =>
  Effect.map(
    cli(root, ["session", "list", "--all", "--limit", "50"]),
    (result) => (result as { readonly items: readonly unknown[] }).items.length,
  );

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "the built CLI lists two accounts of one executor on each of two Nodes with their readings, switches a Session between them and refuses a switch to an executor without a turn start",
  () =>
    Effect.gen(function* () {
      const nodeA = yield* startNode("m-h6a-");
      const nodeB = yield* startNode("m-h6b-", withBareExecutor);

      // Each Node lists its own two codex accounts and its own executors.
      const before = yield* Effect.all([
        listed(nodeA.root),
        listed(nodeB.root),
      ]);
      const [listA, listB] = before;
      [listA, listB].forEach((list) => {
        expect(executorIds(list)).toEqual(
          expect.arrayContaining([EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.codex]),
        );
        expect(
          list.executors
            .find(({ executor }) => executor === EXECUTOR_IDS.codex)
            ?.connections.map(({ connection }) => connection.name),
        ).toEqual(["codex-1", SECOND_ACCOUNT]);
      });
      expect(executorIds(listA)).not.toContain(BARE_EXECUTOR);
      expect(executorIds(listB)).toContain(BARE_EXECUTOR);
      expect(
        listB.executors.find(({ executor }) => executor === BARE_EXECUTOR)
          ?.capabilities,
      ).toEqual([]);

      // A reading is live inside the fleet ask deadline, stale after it, and
      // unknown where the adapter gave none; no number stands for a missing one.
      const first = accountNamed(listA, EXECUTOR_IDS.codex, "codex-1");
      const second = accountNamed(listA, EXECUTOR_IDS.codex, SECOND_ACCOUNT);
      const now = yield* Clock.currentTimeMillis;
      yield* recordReading(nodeA.root, {
        checkedAtMs: now - ONE_HOUR_MS,
        connectionId: second.connection.connectionId,
        usedPercent: 80,
      });
      yield* recordReading(nodeA.root, {
        checkedAtMs: now,
        connectionId: first.connection.connectionId,
        usedPercent: 42,
      });
      const readA = yield* listed(nodeA.root);
      const readings = (list: Listed) =>
        [
          accountNamed(list, EXECUTOR_IDS.codex, "codex-1"),
          accountNamed(list, EXECUTOR_IDS.codex, SECOND_ACCOUNT),
          accountNamed(list, EXECUTOR_IDS.claudeCode, "claude-1"),
        ].map(({ login, usageState }) => [usageState, login]);
      expect(readings(readA)).toEqual([
        ["live", "signed-in"],
        ["stale", "signed-in"],
        ["unknown", "unknown"],
      ]);
      expect(
        accountNamed(readA, EXECUTOR_IDS.claudeCode, "claude-1").connection,
      ).not.toHaveProperty("usage");
      expect(
        readings(yield* listed(nodeB.root)).map(([state]) => state),
      ).toEqual(["unknown", "unknown", "unknown"]);

      // Both accounts of the executor are selectable: a Session starts on each.
      const onFirst = yield* createOn(
        nodeA.root,
        nodeA.workspaceId,
        first.connection.connectionId,
      );
      const onSecond = yield* createOn(
        nodeA.root,
        nodeA.workspaceId,
        second.connection.connectionId,
      );
      expect([onFirst.state, onSecond.state]).toEqual(["idle", "idle"]);
      expect(yield* sessionCount(nodeA.root)).toBe(2);

      // An allowed switch: the preview changes nothing, the piped
      // confirmation moves the Session to the other account under a receipt.
      const preview = (yield* cli(nodeA.root, [
        "session",
        "switch",
        onFirst.sessionId,
        "--connection",
        second.connection.connectionId,
        "--dry-run",
      ])) as Preview;
      expect(preview.sessionId).toBe(onFirst.sessionId);
      expect(preview.target.connectionId).toBe(second.connection.connectionId);
      expect(yield* sessionCount(nodeA.root)).toBe(2);
      const switched = (yield* cli(
        nodeA.root,
        ["session", "switch", "--confirm-stdin"],
        preview,
      )) as Switched;
      expect(switched.sessionId).toBe(onFirst.sessionId);
      expect(switched.sourceSessionId).toBe(onFirst.sessionId);
      expect(switched.connectionId).toBe(second.connection.connectionId);
      expect(switched.executor).toBe(EXECUTOR_IDS.codex);
      expect(switched.receiptId).not.toBe("");
      expect(yield* sessionCount(nodeA.root)).toBe(2);

      // A refused switch names the missing capability and changes nothing.
      const firstB = accountNamed(listB, EXECUTOR_IDS.codex, "codex-1");
      const onB = yield* createOn(
        nodeB.root,
        nodeB.workspaceId,
        firstB.connection.connectionId,
      );
      const refused = yield* runInteractionTestCli(nodeB.root, [
        "session",
        "switch",
        onB.sessionId,
        "--harness",
        BARE_EXECUTOR,
        "--dry-run",
      ]);
      expect(interactionCliError(refused)).toBe("command_not_implemented");
      const { message } = (
        JSON.parse(refused.stderr) as {
          readonly error: { readonly message: string };
        }
      ).error;
      expect(message).toContain(`The ${BARE_EXECUTOR} executor`);
      expect(message).toContain("turnStart");
      expect(yield* sessionCount(nodeB.root)).toBe(1);

      // Node A does not know that executor: the refusal is Node B's alone.
      const unknown = yield* runInteractionTestCli(nodeA.root, [
        "executors",
        "show",
        BARE_EXECUTOR,
      ]);
      expect(interactionCliError(unknown)).toBe("resource_not_found");
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);
