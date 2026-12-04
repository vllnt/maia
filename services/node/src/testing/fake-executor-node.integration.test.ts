import { join } from "node:path";

import { it } from "@effect/vitest";
import {
  type Connection,
  projectListResultSchema,
  sessionListResultSchema,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Clock, Effect, FileSystem } from "effect";
import { expect } from "vitest";

import type { MakeExecutorRuntimes } from "../application/index.js";
import { makeCodexExecutorRuntime } from "../harness/codex/index.js";
import { WORKER_MCP_SERVER } from "../harness/worker-mcp/index.js";
import { serviceDefinition } from "../remote/host/index.js";
import { makeTestProcessResourceManager } from "../runtime/process/resource/index.js";

import {
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "./built-interaction.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "./fake-codex-app-server.js";
import { setUpAsPerson, startFakeExecutorNode } from "./fake-executor-node.js";
import {
  FAKE_EXECUTOR_SLOW_MARKER,
  fakeExecutorAnswer,
  makeFakeExecutorRuntimes,
} from "./fake-executors.js";

type TaskItem = {
  readonly line: number;
  readonly sessionId?: string;
  readonly stage: string;
  readonly turnId?: string;
};

const cli = (root: string, argv: readonly string[]) =>
  Effect.map(runInteractionTestCli(root, argv), (output) => {
    expect(output.stderr, argv.join(" ")).toBe("");
    return interactionCliResult(output);
  });

const tasksOf = (result: unknown): readonly TaskItem[] =>
  (result as { readonly items: readonly TaskItem[] }).items;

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

/** The built CLI's task batch on a Node whose executors are the fakes. */
const runTaskBatch = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { projectId, workspaceId } = yield* projectAndWorkspace(root);
    yield* fs.writeFileString(
      `${root}/tasks.txt`,
      "Review package one.\n\nReview package two.\n",
    );
    const batch = tasksOf(
      yield* cli(root, [
        "session",
        "create",
        "--from-file",
        `${root}/tasks.txt`,
        "--project",
        projectId,
        "--harness",
        "codex-cli",
      ]),
    );
    const single = tasksOf(
      yield* cli(root, [
        "session",
        "create",
        "--workspace",
        workspaceId,
        "--harness",
        "claude-code",
        "--text",
        "Summarize the README.",
      ]),
    );
    return { batch, single, workspaceId };
  });

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "the built CLI creates, starts and sends a Session per task and lists the whole Node",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-tasks-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const { batch, single, workspaceId } = yield* runTaskBatch(root);
      expect(batch.map((item) => [item.line, item.stage])).toEqual([
        [1, "sent"],
        [3, "sent"],
      ]);
      expect(single.map((item) => item.stage)).toEqual(["sent"]);
      const turnIds = [...batch, ...single].map((item) => item.turnId ?? "");
      const waited = turnWaitResultSchema.parse(
        yield* cli(root, [
          "session",
          "turn",
          "wait",
          ...turnIds,
          "--timeout",
          "5s",
        ]),
      );
      expect(waited.turns.map((turn) => turn.state)).toEqual([
        "completed",
        "completed",
        "completed",
      ]);
      const answers = yield* Effect.forEach(turnIds, (turnId) =>
        Effect.map(
          cli(root, ["session", "turn", "show", turnId, "--include-content"]),
          (result) =>
            (result as { readonly turn: { readonly responseText?: string } })
              .turn.responseText,
        ),
      );
      expect(answers).toEqual([
        fakeExecutorAnswer("codex-cli", "Review package one."),
        fakeExecutorAnswer("codex-cli", "Review package two."),
        fakeExecutorAnswer("claude-code", "Summarize the README."),
      ]);

      const created = (yield* cli(root, [
        "session",
        "create",
        "--workspace",
        workspaceId,
        "--harness",
        "claude-code",
      ])) as {
        readonly receipt: { readonly aggregateRevision: string };
        readonly sessionId: string;
        readonly state: string;
      };
      expect(created.state).toBe("idle");
      const started = (yield* cli(root, [
        "session",
        "start",
        created.sessionId,
        "--expected-revision",
        created.receipt.aggregateRevision,
        "--wait",
      ])) as { readonly state: string };
      expect(started.state).toBe("running");

      const listed = sessionListResultSchema.parse(
        yield* cli(root, ["session", "list", "--all", "--limit", "10"]),
      );
      expect(listed.items).toHaveLength(4);
      expect(listed.attention).toEqual([]);
      const needing = sessionListResultSchema.parse(
        yield* cli(root, ["session", "list", "--all", "--attention"]),
      );
      expect(needing.items).toEqual([]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  90_000,
);

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "a turn wait that is already polling never holds back the turn it waits on",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-wait-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const { workspaceId } = yield* projectAndWorkspace(root);
      const slow = tasksOf(
        yield* cli(root, [
          "session",
          "create",
          "--workspace",
          workspaceId,
          "--harness",
          "codex-cli",
          "--text",
          `${FAKE_EXECUTOR_SLOW_MARKER} Review package three.`,
        ]),
      );
      const waitStarted = yield* Clock.currentTimeMillis;
      const slowWait = turnWaitResultSchema.parse(
        yield* cli(root, [
          "session",
          "turn",
          "wait",
          slow[0]?.turnId ?? "",
          "--timeout",
          "30s",
        ]),
      );
      expect(slowWait.turns.map((turn) => turn.state)).toEqual(["completed"]);
      expect((yield* Clock.currentTimeMillis) - waitStarted).toBeLessThan(
        10_000,
      );
    }).pipe(Effect.provide(interactionTestPlatform)),
  60_000,
);

const connection = (connectionId: string, root: string): Connection => ({
  configRoot: { kind: "maia-managed", path: join(root, "account") },
  connectionId,
  createdAt: "2026-10-03T00:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "codex-1",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-10-03T00:00:00.000Z",
});

/**
 * The Node's Codex runtime over the fake app-server, with `path` as the
 * PATH the Node inherited; Claude Code stays the fake executor.
 */
const codexOnPath =
  (
    root: string,
    path: string,
    fileSystem: FileSystem.FileSystem,
  ): MakeExecutorRuntimes =>
  (admission, services) =>
    Effect.gen(function* () {
      const codex = yield* makeCodexExecutorRuntime(
        {
          environment: { ...process.env, ["PATH"]: path },
          fileSystem,
          maiaVersion: "0.0.0",
          manager: makeTestProcessResourceManager().manager,
          readConnection: (connectionId) =>
            Effect.succeed(connection(connectionId, root)),
          recordLimit: () => Effect.void,
          resolveExecutable: () =>
            Effect.succeed({
              executable: process.execPath,
              prefixArguments: [
                join(root, "codex.mjs"),
                join(root, "codex.log"),
                "mcp-worker",
              ],
            }),
          sessionCredential: () =>
            Effect.succeed({
              credentialFile: "/state/session-credentials/session/credential",
              origin: "http://127.0.0.1:41999",
            }),
        },
        { admission },
      );
      const fakes = yield* makeFakeExecutorRuntimes(admission, services);
      return fakes.map((registration) =>
        registration.id === "codex-cli"
          ? { ...registration, runtime: codex }
          : registration,
      );
    });

/** Starts a coding Session on a Node whose PATH is `path`; returns its worker MCP config. */
const workerMcpConfig = (root: string, path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(
      join(root, "codex.mjs"),
      FAKE_CODEX_APP_SERVER_SOURCE,
    );
    yield* startFakeExecutorNode(root, codexOnPath(root, path, fs));
    yield* setUpAsPerson(root);
    const { workspaceId } = yield* projectAndWorkspace(root);
    const created = (yield* cli(root, [
      "session",
      "create",
      "--workspace",
      workspaceId,
      "--harness",
      "codex-cli",
      "--base",
      "main",
    ])) as {
      readonly receipt: { readonly aggregateRevision: string };
      readonly sessionId: string;
    };
    const started = (yield* cli(root, [
      "session",
      "start",
      created.sessionId,
      "--expected-revision",
      created.receipt.aggregateRevision,
      "--wait",
    ])) as { readonly state: string };
    expect(started.state).toBe("running");
    const launches = (yield* fs.readFileString(
      join(root, "codex.log.launches"),
    ))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { readonly argv: string[] });
    return launches
      .at(-1)
      ?.argv.find((argument) =>
        argument.startsWith(`mcp_servers.${WORKER_MCP_SERVER}=`),
      );
  });

const nativeHost =
  process.platform === "linux" ||
  (process.platform === "darwin" && process.arch === "arm64");

it.live.skipIf(!nativeHost)(
  "a coding Session starts its worker MCP when the Node PATH names missing directories and a dangling node",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-path-",
      });
      const bin = join(root, "bin");
      const owner = join(root, "owner-bin");
      yield* fs.makeDirectory(bin);
      yield* fs.makeDirectory(owner);
      yield* fs.writeFileString(join(bin, "maia"), "#!/bin/sh\nexit 0\n", {
        mode: 0o700,
      });
      // The owner's PATH from the smoke run: a stale node link and macOS
      // login entries that do not exist on this machine.
      yield* fs.symlink(join(root, "removed", "node"), join(owner, "node"));
      const path = [
        "/var/run/com.apple.security.cryptexd/codex.system/bootstrap/usr/local/bin",
        "/var/run/com.apple.security.cryptexd/codex.system/bootstrap/usr/bin",
        "/pkg/env/global/bin",
        owner,
        bin,
        "/usr/bin",
        "/bin",
      ].join(":");
      expect(yield* workerMcpConfig(root, path)).toContain(
        `${JSON.stringify(join(yield* fs.realPath(bin), "maia"))},"mcp","--worker","--credential-file",`,
      );
    }).pipe(Effect.provide(interactionTestPlatform)),
  90_000,
);

it.live.skipIf(!nativeHost)(
  "a remote install's unit PATH supplies the release's maia to worker MCP with no other CLI installed",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-unit-path-",
      });
      const releaseId = "0.0.0-0123456789ab";
      const runtimeId = "node-0123456789ab";
      const service = serviceDefinition({
        home: root,
        profile: "dogfood",
        releaseId,
        root,
        runtimeId,
      });
      const path =
        service.environment.find(([name]) => name === "PATH")?.[1] ?? "";
      const release = join(root, "versions", releaseId, "bin");
      yield* fs.makeDirectory(release, { recursive: true });
      yield* fs.makeDirectory(join(root, "runtime", runtimeId, "bin"), {
        recursive: true,
      });
      yield* fs.writeFileString(join(release, "maia"), "#!/bin/sh\nexit 0\n", {
        mode: 0o700,
      });
      expect(path.split(":")).toEqual([
        release,
        join(root, "runtime", runtimeId, "bin"),
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
      ]);
      expect(yield* workerMcpConfig(root, path)).toContain(
        `${JSON.stringify(join(yield* fs.realPath(release), "maia"))},"mcp","--worker","--credential-file",`,
      );
    }).pipe(Effect.provide(interactionTestPlatform)),
  90_000,
);
