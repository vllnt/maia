import { Buffer } from "node:buffer";
import {
  lstat,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  ExecutionFileReadOperation,
  ExecutionFileReadParameters,
  ExecutionFileReadResult,
} from "@maiaos/protocol/execution-candidate";
import { Deferred, Effect, Fiber } from "effect";
import { afterEach, expect, it } from "vitest";

import type { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type {
  ExecutionFileReadSettlement,
  ExecutionInstanceLaunchIdentity,
} from "../storage/index.js";

import { ExecutionFileReader } from "./file-reader.js";

const roots: string[] = [];
const parameters: ExecutionFileReadParameters = {
  commandId: "command_file_read",
  expectedRevision: "1",
  instanceId: "exec_file_read",
  relativePath: "src/index.ts",
};

const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-file-reader-"));
  roots.push(root);
  await mkdir(join(root, "src"));
  return root;
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const pendingOperation = (
  state: "prepared" | "running",
): ExecutionFileReadOperation => ({
  commandId: parameters.commandId,
  id: "operation_file_read",
  instanceId: parameters.instanceId,
  instanceRevision: "2",
  revision: state === "prepared" ? "1" : "2",
  schemaVersion: "maia.execution/v1alpha1",
  state,
});

const preparedResult = (): ExecutionFileReadResult => ({
  delivery: "new",
  method: "execution.file.read",
  operation: pendingOperation("prepared"),
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: parameters.commandId,
    createdAt: "2026-08-20T00:00:00.000Z",
    eventCursor: "1",
    method: "execution.file.read",
    receiptId: "receipt_file_read",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: parameters.instanceId, type: "execution_instance" },
    updatedAt: "2026-08-20T00:00:00.000Z",
  },
});

const settledOperation = (
  settlement: ExecutionFileReadSettlement,
): ExecutionFileReadOperation => {
  const common = {
    commandId: parameters.commandId,
    id: "operation_file_read",
    instanceId: parameters.instanceId,
    instanceRevision: "2",
    revision: "3",
    schemaVersion: "maia.execution/v1alpha1" as const,
  };
  if (settlement.state === "succeeded") {
    return {
      ...common,
      byteLength: settlement.bytes.byteLength,
      bytesBase64: Buffer.from(settlement.bytes).toString("base64"),
      contentDigest: settlement.contentDigest,
      state: "succeeded",
    };
  }
  return settlement.state === "failed"
    ? { ...common, failure: settlement.failure, state: "failed" }
    : { ...common, state: "outcome_unknown" };
};

const identityForRoot = async (
  root: string,
): Promise<ExecutionInstanceLaunchIdentity> => {
  const metadata = await lstat(root, { bigint: true });
  return {
    gitCommonDirectory: root,
    gitCommonDirectoryIdentity: {
      device: metadata.dev,
      inode: metadata.ino,
    },
    instanceId: parameters.instanceId,
    rootIdentity: { device: metadata.dev, inode: metadata.ino },
    rootPath: root,
    workspaceId: "workspace_file_read",
  };
};

const makeServices = (
  identity: ExecutionInstanceLaunchIdentity,
  options: {
    readonly readFile?: (
      identity: ExecutionInstanceLaunchIdentity,
      relativePath: string,
      signal: AbortSignal,
    ) => Promise<Uint8Array>;
    readonly revalidate?: RepositoryInspector["Service"]["revalidate"];
  } = {},
) => {
  const settlements: ExecutionFileReadSettlement[] = [];
  return {
    services: {
      database: {
        claimPreparedExecutionFileRead: () =>
          Effect.succeed({
            kind: "claimed" as const,
            operation: pendingOperation("running"),
            relativePath: parameters.relativePath,
          }),
        prepareExecutionFileRead: () => Effect.succeed(preparedResult()),
        readExecutionInstanceLaunchIdentity: () => Effect.succeed(identity),
        settleExecutionFileRead: (
          _operationId: string,
          settlement: ExecutionFileReadSettlement,
        ) => {
          settlements.push(settlement);
          return Effect.succeed(settledOperation(settlement));
        },
      },
      inspector: {
        inspect: () => Effect.die("inspection not used"),
        revalidate: options.revalidate ?? (() => Effect.void),
      },
      ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
    },
    settlements,
  };
};

const runRead = (services: Parameters<typeof ExecutionFileReader.layer>[0]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const reader = yield* ExecutionFileReader;
      return yield* reader.read(parameters);
    }).pipe(Effect.provide(ExecutionFileReader.layer(services))),
  );

it("reads one stable regular file with a bounded digest", async () => {
  const root = await makeRoot();
  await writeFile(join(root, parameters.relativePath), "hello\n", "utf8");
  const fixture = makeServices(await identityForRoot(root));
  const result = await runRead(fixture.services);

  expect(result.operation).toMatchObject({
    byteLength: 6,
    bytesBase64: Buffer.from("hello\n", "utf8").toString("base64"),
    contentDigest:
      "sha256:5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03",
    state: "succeeded",
  });
  expect(fixture.settlements).toHaveLength(1);
});

it("denies symbolic links and oversized files without returning bytes", async () => {
  const root = await makeRoot();
  const outside = join(root, "outside.ts");
  await writeFile(outside, "secret\n", "utf8");
  await symlink(outside, join(root, parameters.relativePath));
  const linked = makeServices(await identityForRoot(root));
  await expect(runRead(linked.services)).resolves.toMatchObject({
    operation: { failure: "path_invalid", state: "failed" },
  });

  await rm(join(root, parameters.relativePath));
  await writeFile(join(root, parameters.relativePath), Buffer.alloc(65_537));
  const oversized = makeServices(await identityForRoot(root));
  await expect(runRead(oversized.services)).resolves.toMatchObject({
    operation: { failure: "file_too_large", state: "failed" },
  });
});

it("settles unknown when repository identity changes after the read", async () => {
  const root = await makeRoot();
  await writeFile(join(root, parameters.relativePath), "hello\n", "utf8");
  let validations = 0;
  const fixture = makeServices(await identityForRoot(root), {
    revalidate: () => {
      validations += 1;
      return validations === 1
        ? Effect.void
        : Effect.fail(
            makeNodeRuntimeError("repository_invalid", "Repository changed."),
          );
    },
  });

  await expect(runRead(fixture.services)).rejects.toMatchObject({
    code: "repository_invalid",
  });
  expect(fixture.settlements).toEqual([{ state: "outcome_unknown" }]);
});

it("surfaces a durability failure when the unknown settlement cannot persist", async () => {
  const root = await makeRoot();
  await writeFile(join(root, parameters.relativePath), "hello\n", "utf8");
  let validations = 0;
  const fixture = makeServices(await identityForRoot(root), {
    revalidate: () => {
      validations += 1;
      return validations === 1
        ? Effect.void
        : Effect.fail(
            makeNodeRuntimeError("repository_invalid", "Repository changed."),
          );
    },
  });
  const services = {
    ...fixture.services,
    database: {
      ...fixture.services.database,
      settleExecutionFileRead: () =>
        Effect.fail(
          makeNodeRuntimeError("storage_failed", "The read could not settle."),
        ),
    },
  };

  await expect(runRead(services)).rejects.toMatchObject({
    code: "storage_failed",
  });
});

it("propagates interruption and durably settles unknown", async () => {
  const root = await makeRoot();
  const started = Deferred.makeUnsafe<true>();
  const fixture = makeServices(await identityForRoot(root), {
    readFile: (_identity, _relativePath, signal) =>
      new Promise<Uint8Array>((_resolve, reject) => {
        Deferred.doneUnsafe(started, Effect.succeed(true));
        signal.addEventListener(
          "abort",
          () => {
            reject(new Error("aborted"));
          },
          {
            once: true,
          },
        );
      }),
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const reader = yield* ExecutionFileReader;
      const fiber = yield* reader.read(parameters).pipe(Effect.forkChild());
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
    }).pipe(Effect.provide(ExecutionFileReader.layer(fixture.services))),
  );
  expect(fixture.settlements).toEqual([{ state: "outcome_unknown" }]);
});
