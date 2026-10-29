import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { Effect, Layer } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import { ProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { DarwinVouchedTargetExpectation } from "../../runtime/process/resource/launch/index.js";
import type { NativeProcessHostArtifactExpectation } from "../../runtime/process/resource/native-host/artifact/index.js";
import { makePosixNativeProcessHostBootstrap } from "../../runtime/process/resource/native-host/index.js";
import { NodeDatabase } from "../../storage/database/index.js";
import { configureDatabase } from "../../storage/schema/index.js";
import { seedSessionTestProject } from "../../testing/database.js";
import { tablesHoldingOutput } from "../../testing/stored-output.js";

import { makeLiveTerminalRuntime } from "./service.js";

// A real zsh on a PTY takes about 1.5 s idle. This guard sits above the test's 20 s Effect deadline, which reports a hang first.
vi.setConfig({ testTimeout: 30_000 });

const execFilePromise = promisify(execFile);
const packageRoot = resolve(import.meta.dirname, "../../..");
const buildScript = join(packageRoot, "scripts/build-process-host.mjs");
const supported = process.platform === "darwin" && process.arch === "arm64";
const describeDarwin = supported ? describe : describe.skip;
const nullValue: null = JSON.parse("null");

type NativeFixture = {
  readonly artifact: NativeProcessHostArtifactExpectation;
  readonly root: string;
  readonly target: DarwinVouchedTargetExpectation;
};

let fixture: NativeFixture;

const digestFile = async (path: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

const buildFixture = async (): Promise<NativeFixture> => {
  const root = await mkdtemp(join(tmpdir(), "maia-live-terminal-node-"));
  const hostPath = join(root, "maia-process-host-darwin-arm64");
  await execFilePromise(process.execPath, [buildScript, "--output", hostPath]);
  return {
    artifact: {
      basename: "maia-process-host-darwin-arm64",
      nodeExecutablePath: join(root, "maia-node"),
      protocolVersion: 3,
      sha256: await digestFile(hostPath),
      targetTriple: "darwin-arm64",
    },
    root,
    target: {
      adapter: "terminal",
      adapterVersion: "darwin-login-zsh-node-foundation-v1",
      executablePath: "/bin/zsh",
      ownerKinds: ["interactive-terminal"],
      sandboxPolicyRevision: "unsandboxed-cooperative-user-v1",
      sha256: await digestFile("/bin/zsh"),
      vouchPolicyRevision: "interactive-terminal-node-foundation-v1",
    },
  };
};

const profilePaths = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

const seedWorkspace = async (
  paths: ResolvedProfilePaths,
  repositoryRoot: string,
): Promise<void> => {
  const root = await realpath(repositoryRoot);
  // In a linked worktree `.git` is a file, so ask Git for the common directory.
  const { stdout } = await execFilePromise(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: root, encoding: "utf8" },
  );
  const gitCommonDirectory = await realpath(stdout.trim());
  const [rootMetadata, gitMetadata] = await Promise.all([
    lstat(root, { bigint: true }),
    lstat(gitCommonDirectory, { bigint: true }),
  ]);
  const database = new DatabaseSync(paths.databasePath);
  configureDatabase(database);
  const recordedAt = "2026-08-12T07:00:00.000Z";
  seedSessionTestProject(database, "project_live_node", {
    name: "Live Node",
    recordedAt,
  });
  database
    .prepare(
      `INSERT INTO repositories(
        repository_id, project_id, name, location_id, root_path,
        root_path_key, root_device, root_inode, git_common_directory,
        git_common_directory_key, git_common_device, git_common_inode,
        vcs, revision, created_at, updated_at
      ) VALUES (
        'repository_live_node', 'project_live_node', 'Live Node',
        'location_repository_live_node', ?, ?, ?, ?, ?, ?, ?, ?,
        'git', 1, ?, ?
      )`,
    )
    .run(
      root,
      root,
      String(rootMetadata.dev),
      String(rootMetadata.ino),
      gitCommonDirectory,
      gitCommonDirectory,
      String(gitMetadata.dev),
      String(gitMetadata.ino),
      recordedAt,
      recordedAt,
    );
  database
    .prepare(
      `INSERT INTO workspaces(
        workspace_id, project_id, name, kind, state, revision,
        created_at, updated_at
      ) VALUES (
        'workspace_live_node', 'project_live_node', 'main', 'local-main',
        'ready', 1, ?, ?
      )`,
    )
    .run(recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO workspace_checkouts(
        checkout_id, workspace_id, repository_id, role, location_id, path,
        path_key, checkout_mode, branch, base_revision, head_revision, dirty,
        ownership_kind, cleanup_policy, state, revision, created_at, updated_at
      ) VALUES (
        'checkout_live_node', 'workspace_live_node', 'repository_live_node',
        'primary', 'location_checkout_live_node', ?, ?, 'canonical', 'main',
        'unborn', 'unborn', 0, 'canonical', 'never', 'ready', 1, ?, ?
      )`,
    )
    .run(root, root, recordedAt, recordedAt);
  database.close();
};

const waitForOutput = Effect.fn("LiveTerminalIntegration.waitForOutput")(
  function* <TError, TRequirements>(
    read: () => Effect.Effect<string, TError, TRequirements>,
    remaining = 200,
  ): Effect.fn.Return<string, TError, TRequirements> {
    const value = yield* read();
    if (value.includes("MAIA_LIVE_TERMINAL_NODE_OK")) return value;
    if (remaining === 0) {
      return yield* Effect.die("The live Terminal marker did not arrive.");
    }
    yield* Effect.sleep("25 millis");
    return yield* waitForOutput(read, remaining - 1);
  },
);

beforeAll(async () => {
  if (supported) fixture = await buildFixture();
});

afterAll(async () => {
  if (fixture !== undefined) {
    await rm(fixture.root, { force: true, recursive: true });
  }
});

describeDarwin("macOS live Terminal node foundation", () => {
  it("creates, controls, replays, observes, and closes a real /bin/zsh -l", async () => {
    const testRoot = await mkdtemp(join(fixture.root, "node-foundation-"));
    const repositoryRoot = join(testRoot, "repository");
    await execFilePromise("/usr/bin/git", ["init", "--quiet", repositoryRoot]);
    const paths = profilePaths(testRoot);
    const managerLayer = ProcessResourceManager.configuredNativeLayer({
      artifact: fixture.artifact,
      bootstrap: makePosixNativeProcessHostBootstrap({
        targets: [fixture.target],
      }),
    });
    const testLayer = Layer.mergeAll(
      NodeDatabase.layer,
      RepositoryInspector.layer,
    ).pipe(Layer.provideMerge(managerLayer));

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const databaseService = yield* NodeDatabase;
          const manager = yield* ProcessResourceManager;
          const inspector = yield* RepositoryInspector;
          const database = yield* Effect.acquireRelease(
            databaseService.acquire(paths),
            (resource) => resource.release.pipe(Effect.orDie),
          );
          yield* Effect.promise(() => seedWorkspace(paths, repositoryRoot));
          const runtime = yield* makeLiveTerminalRuntime({
            database,
            inspector,
            manager,
          });
          const created = yield* runtime.create({
            columns: 80,
            commandId: "command_live_node_create",
            expectedRevision: "0",
            mode: "interactive",
            rows: 24,
            workspaceId: "workspace_live_node",
          });
          if (created.outcome !== "acknowledged") {
            return yield* Effect.die("The live Terminal create was unknown.");
          }
          const terminalId = created.terminal.id;
          const requested = yield* runtime.requestController({
            commandId: "command_live_node_request",
            requestedLeaseDurationMs: 30_000,
            terminalGeneration: 1,
            terminalId,
          });
          if (requested.outcome !== "acknowledged") {
            return yield* Effect.die("The controller request was unknown.");
          }
          const acquired = yield* runtime.acquireController({
            commandId: "command_live_node_acquire",
            controllerRequestId: requested.controllerRequest.id,
            expectedTerminalRevision: created.terminal.revision,
            terminalGeneration: 1,
            terminalId,
          });
          if (acquired.outcome !== "acknowledged") {
            return yield* Effect.die("The controller acquire was unknown.");
          }
          const controller = {
            epoch: acquired.lease.epoch,
            expiresAt: acquired.lease.expiresAt,
            id: acquired.lease.id,
            revision: acquired.lease.revision,
            terminalGeneration: 1,
            terminalId,
          };
          const resized = yield* runtime.resize({
            columns: 100,
            commandId: "command_live_node_resize",
            controller,
            expectedTerminalRevision: acquired.receipt.terminalRevision,
            rows: 40,
            terminalId,
          });
          if (resized.outcome !== "acknowledged") {
            return yield* Effect.die("The resize outcome was unknown.");
          }
          const input = Buffer.from("printf 'MAIA_LIVE_TERMINAL_NODE_OK\\n'\n");
          const writeParameters = {
            bytesBase64: input.toString("base64"),
            commandId: "command_live_node_write",
            controller,
            expectedTerminalRevision: resized.receipt.terminalRevision,
            inputId: "input_live_node_1",
            inputSequence: 1,
            terminalId,
          } as const;
          const written = yield* runtime.write(writeParameters);
          if (written.outcome !== "acknowledged") {
            return yield* Effect.die("The write outcome was unknown.");
          }
          const duplicateWrite = yield* runtime.write(writeParameters);
          const output = yield* waitForOutput(() =>
            runtime
              .read({
                afterChunkCursor: "0",
                limit: 8,
                terminalId,
              })
              .pipe(
                Effect.map((page) =>
                  page.items
                    .map((chunk) =>
                      Buffer.from(chunk.bytesBase64, "base64").toString("utf8"),
                    )
                    .join(""),
                ),
              ),
          );
          const signalled = yield* runtime.signal({
            commandId: "command_live_node_signal",
            controller,
            expectedTerminalRevision: written.receipt.terminalRevision,
            signal: "interrupt",
            terminalId,
          });
          if (signalled.outcome !== "acknowledged") {
            return yield* Effect.die("The signal outcome was unknown.");
          }
          const closed = yield* runtime.close({
            commandId: "command_live_node_close",
            controller,
            expectedTerminalRevision: signalled.receipt.terminalRevision,
            terminalId,
          });
          const events = yield* database.listTerminalEvents({
            afterTerminalCursor: "0",
            limit: 32,
            terminalId,
          });
          const activeCount = yield* manager.activeCount;
          return {
            activeCount,
            closed,
            duplicateWrite,
            events,
            output,
            written,
          };
        }),
      ).pipe(Effect.provide(testLayer), Effect.timeout("20 seconds")),
    );

    expect(result.output).toContain("MAIA_LIVE_TERMINAL_NODE_OK");
    expect(result.written).toMatchObject({
      acceptedBytes: Buffer.byteLength(
        "printf 'MAIA_LIVE_TERMINAL_NODE_OK\\n'\n",
      ),
      outcome: "acknowledged",
    });
    expect(result.duplicateWrite).toMatchObject({
      outcome: "acknowledged",
      receipt: { delivery: "duplicate", nativeOperationSequence: 3 },
    });
    expect(result.closed).toMatchObject({
      outcome: "acknowledged",
      receipt: {
        nativeAcknowledgement: {
          fact: "known_identity_members_complete",
        },
        nativeOperationSequence: 5,
      },
      terminal: {
        cleanup: { state: "known_identity_members_complete" },
        state: "exited",
      },
    });
    expect(
      result.events.items.some(
        (event) => "type" in event && event.type === "output",
      ),
    ).toBe(false);
    expect(result.activeCount).toBe(0);

    const persisted = new DatabaseSync(paths.databasePath, { readOnly: true });
    const mutations = persisted
      .prepare(
        `SELECT mutation_sequence AS mutationSequence,
          native_operation_sequence AS nativeOperationSequence, method
         FROM terminal_live_mutations ORDER BY mutation_sequence`,
      )
      .all();
    const writeAudit = persisted
      .prepare(
        `SELECT input_byte_length AS byteLength, input_digest AS digest,
          acknowledgement_kind AS acknowledgementKind
         FROM terminal_live_mutations WHERE method = 'terminal.input.write'`,
      )
      .get();
    const rawInputCopies = persisted
      .prepare(
        `SELECT COUNT(*) AS count FROM command_receipts
         WHERE instr(result_json, 'bytesBase64') > 0
           OR instr(result_json, 'MAIA_LIVE_TERMINAL_NODE_OK') > 0`,
      )
      .get();
    const outputColumns = tablesHoldingOutput(
      persisted,
      Buffer.from("MAIA_LIVE_TERMINAL_NODE_OK"),
    );
    persisted.close();
    expect(mutations).toEqual([
      {
        method: "terminal.create",
        mutationSequence: 1,
        nativeOperationSequence: 1,
      },
      {
        method: "terminal.controller.request",
        mutationSequence: 2,
        nativeOperationSequence: nullValue,
      },
      {
        method: "terminal.controller.acquire",
        mutationSequence: 3,
        nativeOperationSequence: nullValue,
      },
      {
        method: "terminal.session.resize",
        mutationSequence: 4,
        nativeOperationSequence: 2,
      },
      {
        method: "terminal.input.write",
        mutationSequence: 5,
        nativeOperationSequence: 3,
      },
      {
        method: "terminal.session.signal",
        mutationSequence: 6,
        nativeOperationSequence: 4,
      },
      {
        method: "terminal.session.close",
        mutationSequence: 7,
        nativeOperationSequence: 5,
      },
    ]);
    expect(writeAudit).toMatchObject({
      acknowledgementKind: "pty-write-accepted",
      byteLength: Buffer.byteLength("printf 'MAIA_LIVE_TERMINAL_NODE_OK\\n'\n"),
    });
    expect(rawInputCopies).toEqual({ count: 0 });
    expect(outputColumns).toEqual([]);
  });
});
