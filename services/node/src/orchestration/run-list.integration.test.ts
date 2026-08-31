import { Buffer } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MAX_ORCHESTRATION_LIST_RESULT_BYTES,
  orchestrationRunListResultSchema,
} from "@maiaos/protocol";
import { connectLocalNode } from "@maiaos/sdk/node";
import { afterEach, expect, it } from "vitest";

import {
  builtSessionTestBudgetMs,
  crashBuiltSessionNode,
  describeStrongBuiltSession,
  parseBuiltSessionResult,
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

const connectClient = async (root: string) => {
  const connection = await connectLocalNode({
    profile: "default",
    runtimeRootOverride: root,
  });
  return connection.client;
};

const graph = {
  dispatchTaskKey: "leaf",
  rootTaskKey: "root",
  tasks: [
    {
      clientKey: "root",
      dependsOn: ["leaf"],
      objective: "Coordinate the bounded run",
    },
    {
      clientKey: "leaf",
      dependsOn: [],
      objective: "Inspect the same objective",
    },
  ],
} as const;

describeStrongBuiltSession("built local-v1 run.list", () => {
  it(
    "pages workspace Runs across restart and fails closed for an unknown workspace",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 8,
        gitCommands: 5,
        sdkCalls: 4,
        shutdowns: 2,
        startups: 2,
      }),
    },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-run-list-"));
      const node = await startBuiltSessionNode({ root });
      const repositoryParent = await mkdtemp(
        join(tmpdir(), "maia-run-list-repo-"),
      );
      repositoryParents.add(repositoryParent);
      const repositoryRoot =
        await initializeSessionGitRepository(repositoryParent);
      const client = await connectClient(node.root);
      const registered = await client.registerProject(
        {
          commandId: "command_run_list_project",
          expectedRevision: "0",
          name: "Run list",
          rootPath: repositoryRoot,
        },
        { messageId: "request_run_list_project" },
      );
      const terminal = await client.createTerminal(
        {
          commandId: "command_run_list_terminal",
          expectedRevision: "0",
          workspaceId: registered.workspace.id,
        },
        { messageId: "request_run_list_terminal" },
      );
      if (!("accepted" in terminal) || terminal.accepted) {
        throw new Error("Expected the unavailable Terminal create result.");
      }
      const createdIds = await [
        "command_run_list_01",
        "command_run_list_02",
        "command_run_list_03",
      ].reduce<Promise<readonly string[]>>(
        async (previous, commandId, index) => {
          const ids = await previous;
          const createdOutput = await runBuiltSessionCli(
            node,
            [
              "run",
              "create",
              registered.workspace.id,
              terminal.terminal.id,
              "--graph-stdin",
              "--command-id",
              commandId,
              "--json",
            ],
            JSON.stringify({
              ...graph,
              tasks: graph.tasks.map((task) => ({
                ...task,
                objective: `${task.objective} ${String(index + 1)}`,
              })),
            }),
          );
          expect(createdOutput.code, createdOutput.stderr).toBe(0);
          return [
            ...ids,
            (
              JSON.parse(createdOutput.stdout) as {
                readonly result: {
                  readonly aggregate: { readonly run: { readonly id: string } };
                };
              }
            ).result.aggregate.run.id,
          ];
        },
        Promise.resolve([]),
      );
      const firstPageOutput = await runBuiltSessionCli(node, [
        "run",
        "list",
        "--workspace",
        registered.workspace.id,
        "--limit",
        "2",
        "--json",
      ]);
      expect(firstPageOutput.code, firstPageOutput.stderr).toBe(0);
      expect(firstPageOutput.stderr).toBe("");
      expect(
        Buffer.byteLength(firstPageOutput.stdout, "utf8"),
      ).toBeLessThanOrEqual(MAX_ORCHESTRATION_LIST_RESULT_BYTES);
      const firstPage = orchestrationRunListResultSchema.parse(
        parseBuiltSessionResult(firstPageOutput.stdout),
      );
      expect(firstPage.items.map((run) => run.id)).toEqual(
        createdIds.slice(0, 2),
      );
      expect(firstPage.nextCursor).toEqual(expect.any(String));
      expect(
        firstPage.items.every(
          (run) => run.workspaceId === registered.workspace.id,
        ),
      ).toBe(true);
      const secondPageOutput = await runBuiltSessionCli(node, [
        "run",
        "list",
        "--workspace",
        registered.workspace.id,
        "--limit",
        "2",
        "--after",
        firstPage.nextCursor ?? "0",
        "--json",
      ]);
      expect(secondPageOutput.code, secondPageOutput.stderr).toBe(0);
      const secondPage = orchestrationRunListResultSchema.parse(
        parseBuiltSessionResult(secondPageOutput.stdout),
      );
      expect(secondPage.items.map((run) => run.id)).toEqual([createdIds[2]]);
      expect(secondPage.nextCursor).toBeUndefined();
      expect(await crashBuiltSessionNode(node)).toBeNull();
      const restarted = await startBuiltSessionNode({ root: node.root });
      const restartedPage = await runBuiltSessionCli(restarted, [
        "run",
        "list",
        "--workspace",
        registered.workspace.id,
        "--limit",
        "2",
        "--json",
      ]);
      expect(restartedPage.code, restartedPage.stderr).toBe(0);
      expect(
        orchestrationRunListResultSchema
          .parse(parseBuiltSessionResult(restartedPage.stdout))
          .items.map((run) => run.id),
      ).toEqual(createdIds.slice(0, 2));
      const missing = await runBuiltSessionCli(restarted, [
        "run",
        "list",
        "--workspace",
        "workspace_missing",
        "--json",
      ]);
      expect(missing.code).toBe(66);
      expect(missing.stdout).toBe("");
      await shutdownBuiltSessionNode(restarted);
    },
  );
});
