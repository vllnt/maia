import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import type {
  ProjectCreateConfirmResult,
  ProjectCreatePreviewResult,
  ProjectRenameConfirmResult,
  ProjectRenamePreviewResult,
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
  captureCliOutput,
  spoolDiagnostics,
} from "../testing/built-cli-output.js";
import { builtNodeHomeEnvironment } from "../testing/built-node-environment.js";

const nodeBin = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const cliBin = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const profile = "built-project";
const evidencePath = fileURLToPath(
  new URL("../../../../.artifacts/task47/built-project.jsonl", import.meta.url),
);
const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);
const environment = (
  root: string,
  extra: readonly (readonly [string, string])[] = [],
) =>
  Object.fromEntries([
    ["HOME", root],
    ["USERPROFILE", root],
    ["TMPDIR", root],
    ["MAIA_TEST_MODE", "1"],
    ["MAIA_CLI_TEST_RUNTIME_ROOT", root],
    ...Object.entries(builtNodeHomeEnvironment(`${root}/.maia`)),
    ["MAIA_NODE_TEST_RUNTIME_ROOT", root],
    ["PATH", `${dirname(process.execPath)}:/usr/bin:/bin`],
    ...extra,
  ]);
/** The test process fixture runs the Node's Git inspection on a machine with no qualified native process host. */
const COOPERATIVE_PROCESSES = [
  ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE", "1"],
] as const;
const startNode = (
  root: string,
  extra: readonly (readonly [string, string])[] = [],
) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<true>();
    const handle = yield* ChildProcess.make(
      process.execPath,
      [nodeBin, "--desktop", "--profile", profile, "--json"],
      {
        cwd: root,
        env: environment(root, extra),
        extendEnv: false,
        forceKillAfter: "1 second",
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
/** A preview step is its leaf's `--dry-run`; a confirm step pipes its input to `--confirm-stdin`. */
const twoPhaseArguments = (action: string): readonly string[] => {
  if (action.endsWith("-preview"))
    return [action.slice(0, -"-preview".length), "--input-stdin", "--dry-run"];
  if (action.endsWith("-confirm"))
    return [action.slice(0, -"-confirm".length), "--confirm-stdin"];
  return [action, "--input-stdin"];
};

const makeCli =
  (root: string) =>
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- The built CLI JSON boundary carries the requested SDK result type.
  <TResult>(action: string, input: unknown) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      const handle = yield* ChildProcess.make(
        process.execPath,
        [
          cliBin,
          "--profile",
          profile,
          "project",
          ...twoPhaseArguments(action),
          "--json",
        ],
        {
          cwd: root,
          env: environment(root),
          extendEnv: false,
          forceKillAfter: "1 second",
          stderr: "pipe",
          stdin: Stream.make(Buffer.from(JSON.stringify(input))),
          stdout: "pipe",
        },
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          captureCliOutput(handle.stdout, "Project CLI stdout"),
          captureCliOutput(handle.stderr, "Project CLI stderr"),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      const elapsedMs = (yield* Clock.currentTimeMillis) - started;
      // Record numeric observations before budget assertions, never proof-bearing output.
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        evidencePath,
        `${JSON.stringify({ action, code: Number(code), elapsedMs, stderrBytes: Buffer.byteLength(stderr), stdoutBytes: Buffer.byteLength(stdout) })}\n`,
        { flag: "a" },
      );
      yield* Effect.logInfo("built-project-cli-measurement", {
        action,
        code: Number(code),
        elapsedMs,
        stderrBytes: Buffer.byteLength(stderr),
        stdoutBytes: Buffer.byteLength(stdout),
      });
      expect(Buffer.byteLength(stderr)).toBeLessThanOrEqual(768);
      if (Number(code) !== 0) {
        expect(stdout === "").toBe(true);
        return {
          code: Number(code),
          errorCode: (JSON.parse(stderr) as { error: { code: string } }).error
            .code,
          stderr,
          stdout,
        } as const;
      }
      expect(stderr === "").toBe(true);
      return {
        code: 0,
        result: (JSON.parse(stdout) as { result: { result: TResult } }).result
          .result,
        stderr,
        stdout,
      } as const;
    }).pipe(Effect.scoped, Effect.timeout("8 seconds"));
const success = <TResult>(response: {
  readonly code: number;
  readonly result?: TResult;
}): TResult => {
  expect(response.code).toBe(0);
  if (response.result === undefined)
    throw new Error("Built Project CLI result missing.");
  return response.result;
};

it.live(
  "built Project CLI creates metadata only and enforces explicit proofs, CAS and original-result replay",
  () =>
    Effect.gen(function* () {
      expect(process.versions.node).toBe("24.22.1");
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(dirname(evidencePath), { recursive: true });
      yield* fs.writeFileString(evidencePath, "");
      const disposable: { path?: string } = {};
      yield* Effect.addFinalizer(() =>
        disposable.path === undefined
          ? Effect.void
          : fs.exists(disposable.path).pipe(
              Effect.tap((exists) =>
                Effect.sync(() => {
                  expect(exists).toBe(false);
                }),
              ),
              Effect.orDie,
            ),
      );
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "m-bp47-",
      });
      disposable.path = root;
      const node = yield* startNode(root);
      const connection = yield* Effect.tryPromise((signal) =>
        connectNodeApi({ profile, runtimeRootOverride: root, signal }),
      );
      const sdk = connection.client;
      const options = { messageId: "request_built_project" };
      const containerInput = {
        commandId: "command_built_parent",
        name: "Personal",
      };
      const parentPreview = yield* Effect.tryPromise(() =>
        sdk.previewContainerCreate(containerInput, options),
      );
      const parent = yield* Effect.tryPromise(() =>
        sdk.confirmContainerCreate(
          {
            ...containerInput,
            inputDigest: parentPreview.inputDigest,
            proof: parentPreview.proof,
          },
          options,
        ),
      );
      const cli = makeCli(root);
      const create = {
        commandId: "command_built_project",
        containerId: parent.container.id,
        expectedContainerRevision: "1",
        name: "Notes",
      };
      const preview = success(
        yield* cli<ProjectCreatePreviewResult>("create-preview", create),
      );
      const before = yield* Effect.tryPromise(() =>
        sdk.listProjects({ afterCursor: "0", limit: 10 }, options),
      );
      expect(before.items).toEqual([]);
      const confirmation = {
        ...create,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      };
      const denied = yield* cli("create-confirm", {
        ...confirmation,
        proof: "x".repeat(43),
      });
      expect(denied.code === 0).toBe(false);
      expect(denied.stderr.includes(preview.proof)).toBe(false);
      const changed = yield* cli("create-confirm", {
        ...confirmation,
        name: "Forged",
      });
      expect(changed.code === 0).toBe(false);
      const createdResponse = yield* cli<ProjectCreateConfirmResult>(
        "create-confirm",
        confirmation,
      );
      const created = success(createdResponse);
      expect(created.project.id).toBe(preview.projectId);
      expect(created.project.revision).toBe("1");
      expect(created.containerRevision).toBe("2");
      expect(created.receipt.target).toEqual({
        id: preview.projectId,
        type: "project",
      });
      expect(createdResponse.stdout.includes(preview.proof)).toBe(false);
      const show = yield* Effect.tryPromise(() =>
        sdk.showProject({ projectId: created.project.id }, options),
      );
      expect(show.repositories).toEqual([]);
      const workspaces = yield* Effect.tryPromise(() =>
        sdk.listWorkspaces(
          { afterCursor: "0", limit: 10, projectId: created.project.id },
          options,
        ),
      );
      expect(workspaces.items).toEqual([]);
      const sessions = yield* Effect.tryPromise(() =>
        sdk.listSessions(
          { afterCursor: "0", limit: 10, projectId: created.project.id },
          options,
        ),
      );
      expect(sessions.items).toEqual([]);
      const rename = {
        commandId: "command_built_rename",
        containerId: parent.container.id,
        expectedRevision: "1",
        name: "Research",
        projectId: created.project.id,
      };
      const renamePreview = success(
        yield* cli<ProjectRenamePreviewResult>("rename-preview", rename),
      );
      const staleInput = {
        ...rename,
        commandId: "command_built_stale",
        name: "Stale",
      };
      const stalePreview = success(
        yield* cli<ProjectRenamePreviewResult>("rename-preview", staleInput),
      );
      const renameConfirmation = {
        ...rename,
        inputDigest: renamePreview.inputDigest,
        proof: renamePreview.proof,
      };
      const renamedResponse = yield* cli<ProjectRenameConfirmResult>(
        "rename-confirm",
        renameConfirmation,
      );
      const renamed = success(renamedResponse);
      expect(renamed.project.name).toBe("Research");
      expect(renamed.project.revision).toBe("2");
      expect(renamedResponse.stdout.includes(renamePreview.proof)).toBe(false);
      const stale = yield* cli("rename-confirm", {
        ...staleInput,
        inputDigest: stalePreview.inputDigest,
        proof: stalePreview.proof,
      });
      expect(stale.errorCode).toBe("storage_conflict");
      const replay = success(
        yield* cli<ProjectCreateConfirmResult>("create-confirm", confirmation),
      );
      expect(replay.delivery).toBe("duplicate");
      expect(replay.project).toEqual(created.project);
      expect(replay.receipt).toEqual(created.receipt);
      const renameReplay = success(
        yield* cli<ProjectRenameConfirmResult>(
          "rename-confirm",
          renameConfirmation,
        ),
      );
      expect(renameReplay.delivery).toBe("duplicate");
      expect(renameReplay.receipt).toEqual(renamed.receipt);
      const changedReplay = yield* cli("rename-confirm", {
        ...renameConfirmation,
        name: "Changed replay",
      });
      expect(changedReplay.code === 0).toBe(false);
      const parentAfter = yield* Effect.tryPromise(() =>
        sdk.showContainer(
          { containerId: parent.container.id, limit: 10 },
          options,
        ),
      );
      expect(parentAfter.container.name).toBe("Personal");
      expect(parentAfter.container.revision).toBe("2");
      expect(parentAfter.projects).toHaveLength(1);
      expect(parentAfter.projects[0]?.name).toBe("Research");
      yield* Effect.tryPromise((signal) =>
        sdk.shutdown({ ...options, signal }),
      );
      expect(
        Number(yield* node.handle.exitCode.pipe(Effect.timeout("8 seconds"))),
      ).toBe(0);
      const stdoutBytes = yield* Fiber.join(node.stdout);
      const stderrBytes = yield* Fiber.join(node.stderr);
      yield* Effect.logInfo("built-project-node-diagnostic-bytes", {
        stderrBytes,
        stdoutBytes,
      });
      yield* Effect.forEach([node.stdoutPath, node.stderrPath], (path) =>
        assertDiagnosticSecretsAbsent(fs.stream(path), [
          parentPreview.proof,
          preview.proof,
          renamePreview.proof,
          stalePreview.proof,
        ]),
      );
    }).pipe(Effect.scoped, Effect.provide(platform)),
  90_000,
);

/** Runs `command` with the test's environment and answers its exit code and standard output. */
const runIn = (
  root: string,
  command: string,
  commandArguments: readonly string[],
) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(command, commandArguments, {
      cwd: root,
      env: environment(root),
      extendEnv: false,
      forceKillAfter: "1 second",
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    });
    const [stdout, , code] = yield* Effect.all(
      [
        captureCliOutput(handle.stdout, `${command} stdout`),
        captureCliOutput(handle.stderr, `${command} stderr`),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return { code: Number(code), stdout };
  }).pipe(Effect.scoped, Effect.timeout("8 seconds"));

/** A Git repository with one empty commit, made by the machine's own Git. */
const gitRepository = (root: string, path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(path, { recursive: true });
    const init = yield* runIn(root, "git", [
      "-C",
      path,
      "init",
      "-q",
      "-b",
      "main",
    ]);
    expect(init.code).toBe(0);
    const commit = yield* runIn(root, "git", [
      "-C",
      path,
      "-c",
      "user.name=Maia Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "First",
    ]);
    expect(commit.code).toBe(0);
    return yield* fs.realPath(path);
  });

it.live(
  "a built Node discovers the repositories of its home code folders over the API and the CLI, and leaves out a registered one",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "m-bpd-",
      });
      const app = yield* gitRepository(root, `${root}/code/app`);
      const notes = yield* gitRepository(root, `${root}/Projects/team/notes`);
      yield* fs.makeDirectory(`${root}/code/app/node_modules/dependency/.git`, {
        recursive: true,
      });
      const node = yield* startNode(root, COOPERATIVE_PROCESSES);
      const connection = yield* Effect.tryPromise((signal) =>
        connectNodeApi({ profile, runtimeRootOverride: root, signal }),
      );
      const sdk = connection.client;
      const options = { messageId: "request_built_discover" };
      const before = yield* Effect.tryPromise(() =>
        sdk.call("project.discover", {}, options),
      );
      expect(before.repositories.map(({ path }) => path).toSorted()).toEqual(
        [app, notes].toSorted(),
      );
      expect(before.repositories[0]?.branch).toBe("main");
      expect(before.roots).toContainEqual({
        path: `${root}/code`,
        state: "scanned",
      });
      expect(before.roots).toContainEqual({
        path: `${root}/Github`,
        state: "missing",
      });
      yield* Effect.tryPromise(() =>
        sdk.registerProject(
          {
            commandId: "command_built_discover",
            expectedRevision: "0",
            name: "app",
            rootPath: app,
          },
          options,
        ),
      );
      const cli = yield* runIn(root, process.execPath, [
        cliBin,
        "--profile",
        profile,
        "--json",
        "project",
        "discover",
      ]);
      expect(cli.code).toBe(0);
      const after = (
        JSON.parse(cli.stdout) as {
          result: { result: { repositories: { path: string }[] } };
        }
      ).result.result;
      expect(after.repositories.map(({ path }) => path)).toEqual([notes]);
      yield* Effect.tryPromise((signal) =>
        sdk.shutdown({ ...options, signal }),
      );
      expect(
        Number(yield* node.handle.exitCode.pipe(Effect.timeout("8 seconds"))),
      ).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  90_000,
);
