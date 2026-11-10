import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import type {
  ContainerCreateConfirmResult,
  ContainerCreatePreviewResult,
  ContainerListResult,
  ContainerRenameConfirmResult,
  ContainerRenamePreviewResult,
  ContainerShowResult,
} from "@maiaos/sdk";
import { connectNodeApi } from "@maiaos/sdk/node";
import {
  Clock,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { expect } from "vitest";

import {
  assertDiagnosticSecretsAbsent,
  captureCliOutput as capture,
  maxCaptureBytes as maxBytes,
  spoolDiagnostics,
} from "../../testing/built-cli-output.js";
import { builtNodeHeadroomEnvironment } from "../../testing/built-node-environment.js";

const nodeBin = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);
const cliBin = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const profile = "built-containers";
const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

const environment = (root: string) =>
  Object.fromEntries([
    ["HOME", root],
    ["USERPROFILE", root],
    ["TMPDIR", root],
    ["MAIA_CLI_TEST_MODE", "1"],
    ["MAIA_CLI_TEST_RUNTIME_ROOT", root],
    ...Object.entries(builtNodeHeadroomEnvironment),
    ["MAIA_NODE_TEST_MODE", "1"],
    ["MAIA_NODE_TEST_RUNTIME_ROOT", root],
    ["PATH", `${dirname(process.execPath)}:/usr/bin:/bin`],
  ]);

const startNode = (root: string) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<true>();
    const handle = yield* ChildProcess.make(
      process.execPath,
      [nodeBin, "--desktop", "--profile", profile, "--json"],
      {
        cwd: root,
        env: environment(root),
        extendEnv: false,
        forceKillAfter: "1 second",
        killSignal: "SIGTERM",
        stderr: "pipe",
        stdin: "ignore",
        stdout: "pipe",
      },
    );
    const stdoutPath = `${root}/node-stdout.log`;
    const stderrPath = `${root}/node-stderr.log`;
    const stdout = yield* spoolDiagnostics(handle.stdout, stdoutPath, (tail) =>
      tail.includes('"maia.node-api.ready"')
        ? Deferred.succeed(ready, true)
        : Effect.void,
    ).pipe(Effect.forkScoped);
    const stderr = yield* spoolDiagnostics(handle.stderr, stderrPath).pipe(
      Effect.forkScoped,
    );
    yield* Deferred.await(ready).pipe(
      Effect.raceFirst(
        handle.exitCode.pipe(
          Effect.flatMap(() =>
            Effect.fail(new Error("Built Node exited before readiness.")),
          ),
        ),
      ),
      Effect.timeout("8 seconds"),
    );
    return { handle, stderr, stderrPath, stdout, stdoutPath };
  });

type Observation = {
  readonly action: string;
  readonly elapsedMs: number;
  readonly stderrBytes: number;
  readonly stdoutBytes: number;
};
const decodeJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Built CLI did not return JSON.");
  }
};

/** A preview step is its leaf's `--dry-run`; a confirm step pipes its input to `--confirm-stdin`. */
const twoPhaseArguments = (action: string): readonly string[] => {
  if (action.endsWith("-preview"))
    return [action.slice(0, -"-preview".length), "--input-stdin", "--dry-run"];
  if (action.endsWith("-confirm"))
    return [action.slice(0, -"-confirm".length), "--confirm-stdin"];
  return [action, "--input-stdin"];
};

const makeCli =
  (root: string, observations: Observation[]) =>
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- The built CLI JSON boundary carries the requested SDK result type.
  <TResult>(
    action: string,
    input?: unknown,
    arguments_: readonly string[] = [],
  ) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      const handle = yield* ChildProcess.make(
        process.execPath,
        [
          cliBin,
          "--profile",
          profile,
          "container",
          ...(input === undefined ? [action] : twoPhaseArguments(action)),
          ...arguments_,
          "--json",
        ],
        {
          cwd: root,
          env: environment(root),
          extendEnv: false,
          forceKillAfter: "1 second",
          stderr: "pipe",
          stdin:
            input === undefined
              ? "ignore"
              : Stream.make(Buffer.from(JSON.stringify(input))),
          stdout: "pipe",
        },
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          capture(handle.stdout, `CLI ${action} stdout`),
          capture(handle.stderr, `CLI ${action} stderr`),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      const elapsedMs = (yield* Clock.currentTimeMillis) - started;
      observations.push({
        action,
        elapsedMs,
        stderrBytes: Buffer.byteLength(stderr),
        stdoutBytes: Buffer.byteLength(stdout),
      });
      // Log numeric evidence, never the capability in preview stdout.
      yield* Effect.logInfo(
        "built-container-cli-measurement",
        observations.at(-1),
      );
      expect(Buffer.byteLength(stderr)).toBeLessThanOrEqual(768);
      if (Number(code) !== 0) {
        expect(stdout === "").toBe(true);
        return {
          code: Number(code),
          errorCode: (decodeJson(stderr) as { error: { code: string } }).error
            .code,
          stderr,
          stdout,
        } as const;
      }
      expect(stderr === "").toBe(true);
      const result = (decodeJson(stdout) as { result: { result: TResult } })
        .result.result;
      return { code: 0, result, stderr, stdout } as const;
    }).pipe(Effect.scoped, Effect.timeout("8 seconds"));

const success = <TResult>(value: {
  readonly code: number;
  readonly result?: TResult;
}): TResult => {
  // Never attach proof-bearing response objects to assertion diagnostics.
  expect(value.code).toBe(0);
  if (value.result === undefined) throw new Error("Built CLI result missing.");
  return value.result;
};

it.live(
  "built container CLI uses authenticated ordinary Node, explicit proofs, CAS, replay and bounded pages",
  () =>
    Effect.gen(function* () {
      expect(process.versions.node).toBe("24.22.1");
      const fs = yield* FileSystem.FileSystem;
      // Register before acquisition so this runs after disposable-root cleanup.
      const disposableRoot: { path?: string } = {};
      yield* Effect.addFinalizer(() =>
        disposableRoot.path === undefined
          ? Effect.void
          : fs.exists(disposableRoot.path).pipe(
              Effect.flatMap((exists) =>
                Effect.sync(() => {
                  expect(exists).toBe(false);
                }),
              ),
              Effect.orDie,
            ),
      );
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "m-bc34-",
      });
      disposableRoot.path = root;
      const node = yield* startNode(root);
      const connection = yield* Effect.tryPromise((signal) =>
        connectNodeApi({ profile, runtimeRootOverride: root, signal }),
      );
      expect(connection.descriptor.endpoint.origin).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+$/u,
      );
      const observations: Observation[] = [];
      const cli = makeCli(root, observations);
      const empty = success(
        yield* cli<ContainerListResult>("list", undefined, ["--limit", "1"]),
      );
      expect(empty.items).toEqual([]);
      const input = {
        commandId: "command_built_container_create",
        name: "Personal",
      };
      const preview = success(
        yield* cli<ContainerCreatePreviewResult>("create-preview", input),
      );
      const before = success(yield* cli<ContainerListResult>("list"));
      expect(before.items).toEqual([]);
      const confirmation = {
        ...input,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      };
      const denied = yield* cli("create-confirm", {
        ...confirmation,
        proof: "x".repeat(43),
      });
      expect(denied.code === 0).toBe(false);
      expect(denied.stderr.includes(preview.proof)).toBe(false);
      const createdResponse = yield* cli<ContainerCreateConfirmResult>(
        "create-confirm",
        confirmation,
      );
      const created = success(createdResponse);
      expect(created.container.id).toBe(preview.containerId);
      expect(created.container.revision).toBe("1");
      expect(created.receipt.target).toEqual({
        id: preview.containerId,
        type: "container",
      });
      expect(createdResponse.stdout.includes(preview.proof)).toBe(false);
      const duplicate = success(
        yield* cli<ContainerCreateConfirmResult>(
          "create-confirm",
          confirmation,
        ),
      );
      expect(duplicate.delivery).toBe("duplicate");
      expect(duplicate.receipt).toEqual(created.receipt);
      const renameInput = {
        commandId: "command_built_container_rename",
        containerId: created.container.id,
        expectedRevision: "1",
        name: "Research",
      };
      const renamePreview = success(
        yield* cli<ContainerRenamePreviewResult>("rename-preview", renameInput),
      );
      const renameConfirmation = {
        ...renameInput,
        inputDigest: renamePreview.inputDigest,
        proof: renamePreview.proof,
      };
      const renamedResponse = yield* cli<ContainerRenameConfirmResult>(
        "rename-confirm",
        renameConfirmation,
      );
      const renamed = success(renamedResponse);
      expect(renamed.container.name).toBe("Research");
      expect(renamed.container.revision).toBe("2");
      expect(renamedResponse.stdout.includes(renamePreview.proof)).toBe(false);
      const stale = yield* cli("rename-preview", {
        ...renameInput,
        commandId: "command_built_stale",
      });
      expect(stale.code === 0).toBe(false);
      const shown = success(
        yield* cli<ContainerShowResult>("show", undefined, [
          created.container.id,
          "--limit",
          "1",
        ]),
      );
      expect(shown.container).toEqual(renamed.container);
      expect(shown.projects).toEqual([]);
      const replay = success(
        yield* cli<ContainerCreateConfirmResult>(
          "create-confirm",
          confirmation,
        ),
      );
      expect(replay.container.revision).toBe("1");
      expect(replay.receipt).toEqual(created.receipt);
      const secondInput = {
        commandId: "command_built_container_second",
        name: "Other",
      };
      const secondPreview = success(
        yield* cli<ContainerCreatePreviewResult>("create-preview", secondInput),
      );
      success(
        yield* cli<ContainerCreateConfirmResult>("create-confirm", {
          ...secondInput,
          inputDigest: secondPreview.inputDigest,
          proof: secondPreview.proof,
        }),
      );
      const page = success(
        yield* cli<ContainerListResult>("list", undefined, ["--limit", "1"]),
      );
      expect(page.items).toHaveLength(1);
      expect(typeof page.nextCursor).toBe("string");
      const next = success(
        yield* cli<ContainerListResult>("list", undefined, [
          "--limit",
          "1",
          "--after",
          page.nextCursor ?? "missing",
        ]),
      );
      expect(next.items).toHaveLength(1);
      expect(next.items[0]?.id === page.items[0]?.id).toBe(false);
      const badCursor = yield* cli("show", undefined, [
        created.container.id,
        "--after",
        page.nextCursor ?? "missing",
      ]);
      expect(badCursor.code === 0).toBe(false);

      const runtime = resolveCurrentLocalNodeProfileLocation({
        profile,
        runtimeRootOverride: root,
      }).runtimeDirectory;
      const credentialPath = `${runtime}/auth.token`;
      const credential = yield* fs.readFileString(credentialPath);
      yield* fs.writeFileString(credentialPath, `${"z".repeat(43)}\n`);
      const unauthorized = yield* cli("list");
      expect(unauthorized.code).toBe(69);
      expect(unauthorized.stderr.includes(credential.trim())).toBe(false);
      yield* fs.writeFileString(credentialPath, credential);
      yield* Effect.tryPromise((signal) =>
        connection.client.shutdown({
          messageId: "request_built_container_shutdown",
          signal,
        }),
      );
      expect(
        Number(yield* node.handle.exitCode.pipe(Effect.timeout("8 seconds"))),
      ).toBe(0);
      const stdoutBytes = yield* Fiber.join(node.stdout);
      const stderrBytes = yield* Fiber.join(node.stderr);
      yield* Effect.logInfo("built-container-node-diagnostic-bytes", {
        stderrBytes,
        stdoutBytes,
      });
      yield* Effect.forEach([node.stdoutPath, node.stderrPath], (path) =>
        assertDiagnosticSecretsAbsent(fs.stream(path), [
          preview.proof,
          renamePreview.proof,
          secondPreview.proof,
          credential.trim(),
        ]),
      );
      expect(
        observations.every(
          (row) => row.stdoutBytes <= maxBytes && row.stderrBytes <= 768,
        ),
      ).toBe(true);
      expect(yield* fs.exists(`${runtime}/connection.json`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  60_000,
);
