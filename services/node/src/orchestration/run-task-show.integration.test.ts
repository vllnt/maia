import { Buffer } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectLocalNode } from "@maiaos/sdk/node";
import { afterEach, expect, it } from "vitest";

import {
  builtSessionTestBudgetMs,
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
  readonly items: readonly {
    readonly clientKey: string;
    readonly id: string;
  }[];
};

type CompactTaskShow = {
  readonly command: "run.task.show";
  readonly task: {
    readonly clientKey: string;
    readonly dependencyTaskIds: readonly string[];
    readonly id: string;
    readonly objective: string;
    readonly revision: string;
    readonly runId: string;
    readonly state: string;
  };
};

const parseCompactTaskList = (output: string): CompactTaskList => {
  const envelope = JSON.parse(output.trim()) as {
    readonly result: CompactTaskList;
  };
  return envelope.result;
};

const parseCompactTaskShow = (output: string): CompactTaskShow => {
  const envelope = JSON.parse(output.trim()) as {
    readonly result: CompactTaskShow;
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

describeStrongBuiltSession("built local-v1 run.task.show", () => {
  it(
    "shows one Task objective without the Run aggregate",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 5,
        gitCommands: 5,
        sdkCalls: 3,
        shutdowns: 1,
        startups: 1,
      }),
    },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-run-task-show-"));
      const node = await startBuiltSessionNode({ root });
      const repositoryParent = await mkdtemp(
        join(tmpdir(), "maia-run-task-show-repo-"),
      );
      repositoryParents.add(repositoryParent);
      const repositoryRoot =
        await initializeSessionGitRepository(repositoryParent);
      const client = await connectClient(node.root);
      const registered = await client.registerProject(
        {
          commandId: "command_run_task_show_project",
          expectedRevision: "0",
          name: "Task show",
          rootPath: repositoryRoot,
        },
        { messageId: "request_run_task_show_project" },
      );
      const terminal = await client.createTerminal(
        {
          commandId: "command_run_task_show_terminal",
          expectedRevision: "0",
          workspaceId: registered.workspace.id,
        },
        { messageId: "request_run_task_show_terminal" },
      );
      if (!("accepted" in terminal) || terminal.accepted) {
        throw new Error("Expected the unavailable Terminal create result.");
      }
      const createdOutput = await runBuiltSessionCli(
        node,
        [
          "run",
          "create",
          registered.workspace.id,
          terminal.terminal.id,
          "--graph-stdin",
          "--command-id",
          "command_run_task_show_01",
          "--json",
        ],
        JSON.stringify(graph),
      );
      expect(createdOutput.code, createdOutput.stderr).toBe(0);
      const runId = parseCompactCreate(createdOutput.stdout).runId;
      const listOutput = await runBuiltSessionCli(node, [
        "run",
        "task",
        "list",
        runId,
        "--json",
      ]);
      expect(listOutput.code, listOutput.stderr).toBe(0);
      const listed = parseCompactTaskList(listOutput.stdout);
      const mid = listed.items.find((task) => task.clientKey === "mid");
      expect(mid).toEqual(expect.objectContaining({ clientKey: "mid" }));
      const showStarted = Date.now();
      const showOutput = await runBuiltSessionCli(node, [
        "run",
        "task",
        "show",
        runId,
        mid?.id ?? "task_missing",
        "--json",
      ]);
      const showElapsedMs = Date.now() - showStarted;
      expect(showOutput.code, showOutput.stderr).toBe(0);
      expect(showElapsedMs).toBeLessThanOrEqual(150);
      const shown = parseCompactTaskShow(showOutput.stdout);
      expect(shown.command).toBe("run.task.show");
      expect(Object.keys(shown)).toEqual(["command", "task"]);
      expect(Object.keys(shown.task)).toEqual([
        "clientKey",
        "dependencyTaskIds",
        "id",
        "objective",
        "revision",
        "runId",
        "state",
      ]);
      expect(shown.task.clientKey).toBe("mid");
      expect(shown.task.objective).toBe("Inspect the intermediate objective");
      expect(shown.task.runId).toBe(runId);
      expect(showOutput.stdout).not.toMatch(
        /Coordinate the bounded three-task run|Inspect the selected dispatch objective|"result":\{"method"|schemaVersion|createdAt|updatedAt|workspaceId|created_by_terminal_handle/u,
      );
      const missing = await runBuiltSessionCli(node, [
        "run",
        "task",
        "show",
        runId,
        "task_missing",
        "--json",
      ]);
      expect(missing.code).toBe(66);
      expect(missing.stdout).toBe("");
      const sdkShow = await client.showOrchestrationRun(
        { runId },
        { messageId: "request_run_task_show_fat_baseline" },
      );
      const showBytes = Buffer.byteLength(showOutput.stdout, "utf8");
      const aggregateBytes = Buffer.byteLength(
        reconstructedRunShowFat(sdkShow),
        "utf8",
      );
      expect(showBytes).toBeLessThanOrEqual(Math.floor(aggregateBytes * 0.75));
      await shutdownBuiltSessionNode(node);
    },
  );
});
