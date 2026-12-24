import { Buffer } from "node:buffer";
import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  ExecutionCommandOperation,
  ExecutionCommandRunParameters,
  ExecutionCommandRunResult,
} from "@maiaos/protocol/execution-candidate";
import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceLaunchRequest } from "../../runtime/process/resource/contract/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";

import { ExecutionCommandRunner } from "./command-runner.js";

const roots: string[] = [];
const nullValue: null = JSON.parse("null");

const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-execution-command-"));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const parameters = (instanceId: string, driver: string) => ({
  argv: [driver],
  commandId: "command_execution_run",
  executable: process.execPath,
  expectedRevision: "1",
  instanceId,
});

const operationRevision = (
  state: ExecutionCommandOperation["state"],
): string => {
  if (state === "prepared") return "1";
  if (state === "running") return "2";
  return "3";
};

const operation = (
  input: ExecutionCommandRunParameters,
  state: ExecutionCommandOperation["state"],
): ExecutionCommandOperation => {
  const common = {
    commandId: input.commandId,
    id: "operation_execution_run",
    instanceId: input.instanceId,
    instanceRevision: "2",
    revision: operationRevision(state),
    schemaVersion: "maia.execution/v1alpha1" as const,
  };
  if (state === "prepared" || state === "running") {
    return { ...common, cleanup: "pending", state };
  }
  if (state === "outcome_unknown") {
    return { ...common, cleanup: "unknown", state };
  }
  return {
    ...common,
    cleanup: "clean",
    exit: { code: 0, signal: nullValue },
    state,
    stderrBase64: "",
    stdoutBase64: Buffer.from("ok\n", "utf8").toString("base64"),
  };
};

const preparedResult = (
  input: ExecutionCommandRunParameters,
): ExecutionCommandRunResult => ({
  delivery: "new",
  method: "execution.command.run",
  operation: operation(input, "prepared"),
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: input.commandId,
    createdAt: "2026-08-20T00:00:00.000Z",
    eventCursor: "1",
    method: "execution.command.run",
    receiptId: "receipt_execution_run",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: input.instanceId, type: "execution_instance" },
    updatedAt: "2026-08-20T00:00:00.000Z",
  },
});

it("runs one exact repository-bound process with node-owned limits and environment", async () => {
  const root = await makeRoot();
  const driver = `${root}/driver.mjs`;
  await writeFile(
    driver,
    'process.stdout.write("ok\\n"); process.exitCode = 0;\n',
    { encoding: "utf8", mode: 0o700 },
  );
  const input = parameters("exec_command", driver);
  const prepared = preparedResult(input);
  const observed: ProcessResourceLaunchRequest[] = [];
  const fixture = makeTestProcessResourceManager({
    admitRequest: (request) => {
      observed.push(request);
      return Effect.succeed(request);
    },
    maximumActiveProcesses: 1,
  });
  const rootMetadata = await lstat(root, { bigint: true });
  const settled: unknown[] = [];
  const services = {
    database: {
      claimPreparedExecutionCommand: () =>
        Effect.succeed({
          arguments_: input.argv,
          executable: input.executable,
          kind: "claimed" as const,
          operation: operation(input, "running"),
        }),
      prepareExecutionCommand: () => Effect.succeed(prepared),
      readExecutionInstanceLaunchIdentity: () =>
        Effect.succeed({
          gitCommonDirectory: root,
          gitCommonDirectoryIdentity: {
            device: rootMetadata.dev,
            inode: rootMetadata.ino,
          },
          instanceId: input.instanceId,
          rootIdentity: { device: rootMetadata.dev, inode: rootMetadata.ino },
          rootPath: root,
          workspaceId: "workspace_command",
        }),
      settleExecutionCommand: (_operationId: string, settlement: unknown) => {
        settled.push(settlement);
        return Effect.succeed(operation(input, "succeeded"));
      },
    },
    inspector: {
      inspect: () => Effect.die("inspection not used"),
      revalidate: () => Effect.void,
    },
    manager: fixture.manager,
  };

  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const runner = yield* ExecutionCommandRunner;
      return yield* runner.run(input);
    }).pipe(Effect.provide(ExecutionCommandRunner.layer(services))),
  );

  expect(result.operation).toMatchObject({
    cleanup: "clean",
    state: "succeeded",
  });
  expect(observed).toHaveLength(1);
  expect(observed[0]).toMatchObject({
    arguments_: [driver],
    environment: Object.fromEntries([
      ["LANG", "C"],
      ["LC_ALL", "C"],
      ["NO_COLOR", "1"],
      ["PATH", "/usr/bin:/bin:/usr/sbin:/sbin"],
    ]),
    executable: process.execPath,
    owner: {
      commandId: input.commandId,
      kind: "execution-command",
      workspaceId: "workspace_command",
    },
    standardInput: "ignore",
    workingDirectory: root,
  });
  expect(settled).toEqual([
    {
      exit: { code: 0, signal: nullValue, state: "exited" },
      state: "succeeded",
      stderr: Buffer.alloc(0),
      stdout: Buffer.from("ok\n", "utf8"),
    },
  ]);
  expect(fixture.processes.size).toBe(0);
});

const replacedRepository = async () => {
  const root = await makeRoot();
  const input = parameters("exec_replaced", `${root}/driver.mjs`);
  const prepared = preparedResult(input);
  const claims = { count: 0 };
  const fixture = makeTestProcessResourceManager();
  const rootMetadata = await lstat(root, { bigint: true });
  const services = {
    database: {
      claimPreparedExecutionCommand: () => {
        claims.count += 1;
        return Effect.die("must not claim");
      },
      prepareExecutionCommand: () => Effect.succeed(prepared),
      readExecutionInstanceLaunchIdentity: () =>
        Effect.succeed({
          gitCommonDirectory: root,
          gitCommonDirectoryIdentity: {
            device: rootMetadata.dev,
            inode: rootMetadata.ino,
          },
          instanceId: input.instanceId,
          rootIdentity: { device: rootMetadata.dev, inode: rootMetadata.ino },
          rootPath: root,
          workspaceId: "workspace_replaced",
        }),
      settleExecutionCommand: () => Effect.succeed(prepared.operation),
    },
    inspector: {
      inspect: () => Effect.die("inspection not used"),
      revalidate: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "repository_invalid",
            "The registered repository identity changed.",
          ),
        ),
    },
    manager: fixture.manager,
  };
  return { claims, fixture, input, services };
};

const runCommand = (
  services: Parameters<typeof ExecutionCommandRunner.layer>[0],
  input: ExecutionCommandRunParameters,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runner = yield* ExecutionCommandRunner;
      return yield* runner.run(input);
    }).pipe(Effect.provide(ExecutionCommandRunner.layer(services))),
  );

it("fails before claim when the registered repository identity changed", async () => {
  const { claims, fixture, input, services } = await replacedRepository();

  await expect(runCommand(services, input)).rejects.toMatchObject({
    code: "repository_invalid",
  });
  expect(claims.count).toBe(0);
  expect(fixture.processes.size).toBe(0);
});

it("surfaces a durability failure when the unknown settlement cannot persist", async () => {
  const { input, services } = await replacedRepository();
  const unsettled = {
    ...services,
    database: {
      ...services.database,
      settleExecutionCommand: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "storage_failed",
            "The command could not settle.",
          ),
        ),
    },
  };

  await expect(runCommand(unsettled, input)).rejects.toMatchObject({
    code: "storage_failed",
  });
});
