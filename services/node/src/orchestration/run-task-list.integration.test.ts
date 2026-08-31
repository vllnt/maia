import { Buffer } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES } from "@maiaos/protocol";
import { connectLocalNode } from "@maiaos/sdk/node";
import { afterEach, expect, it } from "vitest";

import {
  builtSessionTestBudgetMs,
  crashBuiltSessionNode,
  describeStrongBuiltSession,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "../session/testing/built-session-node.js";
import { initializeSessionGitRepository } from "../session/testing/git-repository.js";

const repositoryParents = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...repositoryParents].map((path) =>
      rm(path, { force: true, recursive: true }),
    ),
  );
  repositoryParents.clear();
});

const graph = {
  dispatchTaskKey: "leaf",
  rootTaskKey: "root",
  tasks: [
    {
      clientKey: "root",
      dependsOn: ["mid"],
      objective: "Coordinate the bounded three-task run",
    },
    {
      clientKey: "mid",
      dependsOn: ["leaf"],
      objective: "Inspect the intermediate objective",
    },
    {
      clientKey: "leaf",
      dependsOn: [],
      objective: "Inspect the selected dispatch objective",
    },
  ],
} as const;

type CompactTaskList = {
  readonly command: "run.task.list";
  readonly count: number;
  readonly items: readonly {
    readonly clientKey: string;
    readonly dependencyTaskIds: readonly string[];
    readonly id: string;
    readonly revision: string;
    readonly state: string;
  }[];
  readonly nextCursor?: string;
  readonly runId: string;
};

const parseCompactTaskList = (output: string): CompactTaskList => {
  const envelope = JSON.parse(output.trim()) as {
    readonly result: CompactTaskList;
  };
  return envelope.result;
};

const parseCompactCreate = (output: string): { readonly runId: string } => {
  const envelope = JSON.parse(output.trim()) as {
    readonly result: {
      readonly aggregate: { readonly run: { readonly id: string } };
    };
  };
  return { runId: envelope.result.aggregate.run.id };
};

const reconstructedRunShowFat = (value: unknown): string =>
  `${JSON.stringify({ ok: true, result: { command: "run.show", result: value } })}\n`;

const connectClient = async (root: string) => {
  const connection = await connectLocalNode({
    profile: "default",
    runtimeRootOverride: root,
  });
  return connection.client;
};

describeStrongBuiltSession("built local-v1 run.task.list", () => {
  it(
    "pages Run Tasks across restart and stays smaller than run.show",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 13,
        gitCommands: 5,
        sdkCalls: 3,
        shutdowns: 2,
        startups: 2,
      }),
    },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-run-task-list-"));
      const node = await startBuiltSessionNode({ root });
      const repositoryParent = await mkdtemp(
        join(tmpdir(), "maia-run-task-list-repo-"),
      );
      repositoryParents.add(repositoryParent);
      const repositoryRoot =
        await initializeSessionGitRepository(repositoryParent);
      const client = await connectClient(node.root);
      const registered = await client.registerProject(
        {
          commandId: "command_run_task_list_project",
          expectedRevision: "0",
          name: "Task list",
          rootPath: repositoryRoot,
        },
        { messageId: "request_run_task_list_project" },
      );
      const terminal = await client.createTerminal(
        {
          commandId: "command_run_task_list_terminal",
          expectedRevision: "0",
          workspaceId: registered.workspace.id,
        },
        { messageId: "request_run_task_list_terminal" },
      );
      if (!("accepted" in terminal) || terminal.accepted) {
        throw new Error("Expected the unavailable Terminal create result.");
      }
      const workspaceId = registered.workspace.id;
      const terminalId = terminal.terminal.id;
      const createdOutput = await runBuiltSessionCli(
        node,
        [
          "run",
          "create",
          workspaceId,
          terminalId,
          "--graph-stdin",
          "--command-id",
          "command_run_task_list_01",
          "--json",
        ],
        JSON.stringify(graph),
      );
      expect(createdOutput.code, createdOutput.stderr).toBe(0);
      const runId = parseCompactCreate(createdOutput.stdout).runId;
      const sdkShow = await client.showOrchestrationRun(
        { runId },
        { messageId: "request_run_task_list_fat_baseline" },
      );
      const expectedIds = sdkShow.aggregate.tasks.map((task) => task.id);
      const listStarted = Date.now();
      const defaultPageOutput = await runBuiltSessionCli(node, [
        "run",
        "task",
        "list",
        runId,
        "--json",
      ]);
      const listElapsedMs = Date.now() - listStarted;
      expect(defaultPageOutput.code, defaultPageOutput.stderr).toBe(0);
      expect(defaultPageOutput.stderr).toBe("");
      expect(listElapsedMs).toBeLessThanOrEqual(150);
      expect(
        Buffer.byteLength(defaultPageOutput.stdout, "utf8"),
      ).toBeLessThanOrEqual(MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES);
      const defaultPage = parseCompactTaskList(defaultPageOutput.stdout);
      expect(defaultPage.command).toBe("run.task.list");
      expect(defaultPage.runId).toBe(runId);
      expect(defaultPage.items.map((task) => task.id)).toEqual(expectedIds);
      expect(defaultPage.nextCursor).toBeUndefined();
      expect(Object.keys(defaultPage)).toEqual([
        "command",
        "count",
        "items",
        "runId",
      ]);
      expect(Object.keys(defaultPage.items[0] ?? {})).toEqual([
        "clientKey",
        "dependencyTaskIds",
        "id",
        "revision",
        "state",
      ]);
      expect(defaultPageOutput.stdout).not.toMatch(
        /objective|schemaVersion|createdAt|updatedAt|socket|token|ORCA_|created_by_terminal_handle|pane_key|process_incarnation/u,
      );
      const firstPageOutput = await runBuiltSessionCli(node, [
        "run",
        "task",
        "list",
        runId,
        "--limit",
        "1",
        "--json",
      ]);
      expect(firstPageOutput.code, firstPageOutput.stderr).toBe(0);
      const firstPage = parseCompactTaskList(firstPageOutput.stdout);
      expect(firstPage.items.map((task) => task.id)).toEqual([expectedIds[0]]);
      expect(firstPage.nextCursor).toEqual(expect.any(String));
      const secondPageOutput = await runBuiltSessionCli(node, [
        "run",
        "task",
        "list",
        runId,
        "--limit",
        "1",
        "--after",
        firstPage.nextCursor ?? "0",
        "--json",
      ]);
      expect(secondPageOutput.code, secondPageOutput.stderr).toBe(0);
      const secondPage = parseCompactTaskList(secondPageOutput.stdout);
      expect(secondPage.items.map((task) => task.id)).toEqual([expectedIds[1]]);
      expect(secondPage.nextCursor).toEqual(expect.any(String));
      const thirdPageOutput = await runBuiltSessionCli(node, [
        "run",
        "task",
        "list",
        runId,
        "--limit",
        "1",
        "--after",
        secondPage.nextCursor ?? "0",
        "--json",
      ]);
      expect(thirdPageOutput.code, thirdPageOutput.stderr).toBe(0);
      const thirdPage = parseCompactTaskList(thirdPageOutput.stdout);
      expect(thirdPage.items.map((task) => task.id)).toEqual([expectedIds[2]]);
      expect(thirdPage.nextCursor).toBeUndefined();
      const emptyOutput = await runBuiltSessionCli(node, [
        "run",
        "task",
        "list",
        runId,
        "--after",
        "9223372036854775807",
        "--json",
      ]);
      expect(emptyOutput.code, emptyOutput.stderr).toBe(0);
      expect(Buffer.byteLength(emptyOutput.stdout, "utf8")).toBeLessThanOrEqual(
        512,
      );
      const listBytes = Buffer.byteLength(defaultPageOutput.stdout, "utf8");
      const showBytes = Buffer.byteLength(
        reconstructedRunShowFat(sdkShow),
        "utf8",
      );
      expect(listBytes).toBeLessThanOrEqual(Math.floor(showBytes * 0.75));
      const humanOutput = await runBuiltSessionCli(node, [
        "run",
        "task",
        "list",
        runId,
      ]);
      expect(humanOutput.code, humanOutput.stderr).toBe(0);
      const humanLines = humanOutput.stdout.split("\n");
      expect(humanLines[0]).toBe(`run.task.list\t${runId}\t3\t-`);
      expect(humanLines[1]?.split("\t")).toHaveLength(4);
      expect(humanOutput.stdout).not.toMatch(/objective|\{/u);
      expect(await crashBuiltSessionNode(node)).toBeNull();
      const restarted = await startBuiltSessionNode({ root: node.root });
      const restartedPage = await runBuiltSessionCli(restarted, [
        "run",
        "task",
        "list",
        runId,
        "--json",
      ]);
      expect(restartedPage.code, restartedPage.stderr).toBe(0);
      expect(
        parseCompactTaskList(restartedPage.stdout).items.map((task) => task.id),
      ).toEqual(expectedIds);
      const missing = await runBuiltSessionCli(restarted, [
        "run",
        "task",
        "list",
        "run_missing",
        "--json",
      ]);
      expect(missing.code).toBe(66);
      expect(missing.stdout).toBe("");
      const rejected = await Promise.all(
        [
          ["run", "task", "list", runId, "--scope", "current", "--json"],
          ["run", "task", "list", runId, "--run", runId, "--json"],
          [
            "run",
            "task",
            "list",
            runId,
            "--session-id",
            "session_01",
            "--json",
          ],
          ["run", "task", "list", "--json"],
          ["run", "task", "list", runId, "--limit", "33", "--json"],
        ].map((arguments_) => runBuiltSessionCli(restarted, arguments_)),
      );
      expect(rejected.map((result) => result.code)).toEqual([
        64, 64, 64, 64, 64,
      ]);
      const help = await runBuiltSessionCli(restarted, ["help", "--json"]);
      expect(help.code, help.stderr).toBe(0);
      expect(help.stdout).toMatch(/run task list <run-id>/u);
      expect(help.stdout).not.toMatch(
        /task-update|worker dispatch|release-qualified/u,
      );
      await shutdownBuiltSessionNode(restarted);
    },
  );
});
