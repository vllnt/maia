import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
  arch,
  cpus,
  hostname,
  platform,
  release,
  tmpdir,
  totalmem,
} from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { connectLocalNode } from "@maiaos/sdk/node";
import { afterEach, expect, it } from "vitest";

import {
  describeStrongBuiltSession,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "../session/testing/built-session-node.js";
import { initializeSessionGitRepository } from "../session/testing/git-repository.js";

const RUNS = 30;
const WARMUPS = 3;
const EVIDENCE_PATH = fileURLToPath(
  new URL(
    "../../../../.artifacts/benchmarks/orchestration-local-v1.json",
    import.meta.url,
  ),
);
const NODE_ARTIFACT_PATH = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_ARTIFACT_PATH = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);

const repositoryParents = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...repositoryParents].map(async (path) => {
      await rm(path, { force: true, recursive: true });
    }),
  );
  repositoryParents.clear();
});

const percentile = (samples: readonly number[], proportion: number): number => {
  const ordered = [...samples].sort((left, right) => left - right);
  const index = Math.max(0, Math.ceil(ordered.length * proportion) - 1);
  const value = ordered[index];
  if (value === undefined)
    throw new Error("A performance distribution is empty.");
  return value;
};

const measure = async (operation: (index: number) => Promise<void> | void) => {
  await Array.from({ length: WARMUPS }, (_, index) => -index - 1).reduce(
    async (previous, index) => {
      await previous;
      await operation(index);
    },
    Promise.resolve(),
  );
  const samples = await Array.from(
    { length: RUNS },
    (_, value) => value,
  ).reduce(async (previous, index) => {
    const collected = await previous;
    const startedAt = performance.now();
    await operation(index);
    return [...collected, performance.now() - startedAt];
  }, Promise.resolve<number[]>([]));
  return {
    maximumMs: Math.max(...samples),
    p50Ms: percentile(samples, 0.5),
    p95Ms: percentile(samples, 0.95),
    samplesMs: samples,
  };
};

const artifactIdentity = async (path: string) => {
  const bytes = await readFile(path);
  return {
    bytes: bytes.byteLength,
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
};

describeStrongBuiltSession("built local-v1 orchestration performance", () => {
  it.runIf(process.env.MAIA_ORCHESTRATION_PERFORMANCE_EVIDENCE === "1")(
    "retains bounded SDK check/ack and built CLI latency",
    async () => {
      expect(process.version).toBe("v24.19.0");
      const repositoryParent = await mkdtemp(join(tmpdir(), "maia-orch-perf-"));
      repositoryParents.add(repositoryParent);
      const repositoryRoot =
        await initializeSessionGitRepository(repositoryParent);
      const root = await mkdtemp(join(tmpdir(), "m-op-"));
      const node = await startBuiltSessionNode({ root });
      const connection = await connectLocalNode({
        profile: "default",
        runtimeRootOverride: node.root,
      });
      const registered = await connection.client.registerProject(
        {
          commandId: "command_orchestration_performance_project",
          expectedRevision: "0",
          name: "Orchestration performance",
          rootPath: repositoryRoot,
        },
        { messageId: "request_orchestration_performance_project" },
      );
      const terminal = await connection.client.createTerminal(
        {
          commandId: "command_orchestration_performance_terminal",
          expectedRevision: "0",
          workspaceId: registered.workspace.id,
        },
        { messageId: "request_orchestration_performance_terminal" },
      );
      if (!("accepted" in terminal) || terminal.accepted) {
        throw new Error("Expected the unavailable Terminal create result.");
      }
      const graph = {
        dispatchTaskKey: "dispatch",
        rootTaskKey: "dispatch",
        tasks: [
          {
            clientKey: "dispatch",
            dependsOn: [],
            objective: "Measure bounded control paths",
          },
        ],
      };
      const createdOutput = await runBuiltSessionCli(
        node,
        [
          "run",
          "create",
          registered.workspace.id,
          terminal.terminal.id,
          "--graph-stdin",
          "--command-id",
          "command_orchestration_performance_run",
          "--json",
        ],
        JSON.stringify(graph),
      );
      expect(createdOutput.code, createdOutput.stderr).toBe(0);
      const created = (
        JSON.parse(createdOutput.stdout) as {
          readonly result: {
            readonly aggregate: {
              readonly dispatch: { readonly id: string };
              readonly run: { readonly id: string };
            };
            readonly initialDelivery: { readonly deliveryId: string };
          };
        }
      ).result;
      const inboxParameters = {
        coordinatorEpoch: 1 as const,
        limit: 8,
        owner: { id: created.aggregate.dispatch.id, kind: "dispatch" as const },
        runId: created.aggregate.run.id,
      };
      const check = await measure(async (index) => {
        await connection.client.checkOrchestrationInbox(inboxParameters, {
          messageId: `request_orchestration_performance_check_${String(index)}`,
        });
      });
      const checked = await connection.client.checkOrchestrationInbox(
        inboxParameters,
        { messageId: "request_orchestration_performance_check_final" },
      );
      const acknowledged =
        await connection.client.acknowledgeOrchestrationDelivery(
          {
            commandId: "command_orchestration_performance_ack_initial",
            coordinatorEpoch: 1,
            deliveryId: created.initialDelivery.deliveryId,
            expectedMailboxRevision: checked.mailbox.revision,
            owner: inboxParameters.owner,
            runId: created.aggregate.run.id,
          },
          { messageId: "request_orchestration_performance_ack_initial" },
        );
      const acknowledgement = await measure(async (index) => {
        await connection.client.acknowledgeOrchestrationDelivery(
          {
            commandId: `command_orchestration_performance_ack_${String(index).replace("-", "warm")}`,
            coordinatorEpoch: 1,
            deliveryId: created.initialDelivery.deliveryId,
            expectedMailboxRevision: acknowledged.mailbox.revision,
            owner: inboxParameters.owner,
            runId: created.aggregate.run.id,
          },
          {
            messageId: `request_orchestration_performance_ack_${String(index)}`,
          },
        );
      });
      const cli = await measure(async () => {
        const output = await runBuiltSessionCli(node, [
          "run",
          "inbox",
          "check",
          created.aggregate.run.id,
          "--owner",
          "dispatch",
          "--owner-id",
          created.aggregate.dispatch.id,
          "--coordinator-epoch",
          "1",
          "--json",
        ]);
        expect(output.code, output.stderr).toBe(0);
      });
      expect(check.p95Ms).toBeLessThanOrEqual(10);
      expect(acknowledgement.p95Ms).toBeLessThanOrEqual(20);
      expect(cli.p95Ms).toBeLessThanOrEqual(150);
      const evidence = {
        artifacts: {
          cli: await artifactIdentity(CLI_ARTIFACT_PATH),
          node: await artifactIdentity(NODE_ARTIFACT_PATH),
        },
        host: {
          arch: arch(),
          cpu: cpus()[0]?.model ?? "unavailable",
          hostname: hostname(),
          memoryBytes: totalmem(),
          osPlatform: platform(),
          osRelease: release(),
        },
        measurements: { acknowledgement, check, cli },
        recordedAt: new Date().toISOString(),
        runtime: { execPath: process.execPath, version: process.version },
        schemaVersion: "maia.benchmark/orchestration-local-v1",
        source: {
          head: execFileSync("git", ["rev-parse", "HEAD"], {
            encoding: "utf8",
          }).trim(),
          state: "dirty-development-candidate",
        },
        targetsMs: { acknowledgementP95: 20, checkP95: 10, cliP95: 150 },
      };
      await mkdir(dirname(EVIDENCE_PATH), { recursive: true });
      await writeFile(
        EVIDENCE_PATH,
        `${JSON.stringify(evidence, undefined, 2)}\n`,
        {
          encoding: "utf8",
          mode: 0o600,
        },
      );
      expect(await shutdownBuiltSessionNode(node)).toBe(0);
    },
  );
});
