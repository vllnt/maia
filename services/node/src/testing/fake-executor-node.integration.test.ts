import { join } from "node:path";

import { it } from "@effect/vitest";
import {
  type Connection,
  projectListResultSchema,
  sessionEventsListResultSchema,
  sessionListResultSchema,
  sessionShowResultSchema,
  TURN_INTERRUPT_DEADLINE_MS,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Clock, Effect, Exit, FileSystem, Schedule, Schema } from "effect";
import { expect } from "vitest";

import type { MakeExecutorRuntimes } from "../application/index.js";
import { makeCodexExecutorRuntime } from "../harness/codex/index.js";
import { WORKER_MCP_SERVER } from "../harness/worker-mcp/index.js";
import { makeTestProcessResourceManager } from "../runtime/process/resource/index.js";

import {
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
  runInteractionTestCliWith,
} from "./built-interaction.js";
import {
  FAKE_CODEX_APP_SERVER_SOURCE,
  FAKE_CODEX_HANG_MARKER,
} from "./fake-codex-app-server.js";
import { setUpAsPerson, startFakeExecutorNode } from "./fake-executor-node.js";
import {
  FAKE_EXECUTOR_SLOW_MARKER,
  fakeExecutorAnswer,
  makeFakeExecutorRuntimes,
} from "./fake-executors.js";
import { workspaceWorkerCli } from "./worker-cli.js";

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
 * The Node's Codex runtime over the fake app-server in `mode`, with `path`
 * as the PATH the Node inherited; Claude Code stays the fake executor.
 */
const codexOnPath =
  (
    root: string,
    path: string,
    fake: {
      readonly fileSystem: FileSystem.FileSystem;
      readonly mode: string;
    },
  ): MakeExecutorRuntimes =>
  (admission, services) =>
    Effect.gen(function* () {
      const codex = yield* makeCodexExecutorRuntime(
        {
          environment: { ...process.env, ["PATH"]: path },
          fileSystem: fake.fileSystem,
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
                fake.mode,
              ],
            }),
          sessionCredential: () =>
            Effect.succeed({
              credentialFile: "/state/session-credentials/session/credential",
              origin: "http://127.0.0.1:41999",
            }),
          workerCli: workspaceWorkerCli(),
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

/** Starts a coding Session on the real Codex runtime over the fake app-server, on a Node whose PATH is `path`. */
const startCodexSession = (root: string, path: string, mode = "mcp-worker") =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(
      join(root, "codex.mjs"),
      FAKE_CODEX_APP_SERVER_SOURCE,
    );
    yield* startFakeExecutorNode(
      root,
      codexOnPath(root, path, { fileSystem: fs, mode }),
    );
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
    return created.sessionId;
  });

/** Starts a coding Session on a Node whose PATH is `path`; returns its worker MCP config. */
const workerMcpConfig = (root: string, path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* startCodexSession(root, path);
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
  "a coding Session's worker MCP runs the Node's own runtime and CLI, whatever maia and node lead the Node's PATH",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-path-",
      });
      const stale = join(root, "stale-bin");
      yield* fs.makeDirectory(stale);
      // A stale development shim and a dangling node link ahead of
      // everything, then macOS login entries that do not exist here.
      yield* fs.writeFileString(join(stale, "maia"), "#!/bin/sh\nexit 126\n", {
        mode: 0o700,
      });
      yield* fs.symlink(join(root, "removed", "node"), join(stale, "node"));
      const path = [
        stale,
        "/var/run/com.apple.security.cryptexd/codex.system/bootstrap/usr/bin",
        "/pkg/env/global/bin",
        "/usr/bin",
        "/bin",
      ].join(":");
      const own = workspaceWorkerCli();
      const entry = yield* fs.realPath(own.entries.at(-1) ?? "");
      expect(yield* workerMcpConfig(root, path)).toContain(
        `${JSON.stringify(yield* fs.realPath(process.execPath))},${JSON.stringify(entry)},"mcp","--worker","--credential-file",`,
      );
    }).pipe(Effect.provide(interactionTestPlatform)),
  90_000,
);

it.live.skipIf(!nativeHost)(
  "a confirmed /compact records one turn.compacted event that the CLI lists",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-compact-",
      });
      const sessionId = yield* startCodexSession(root, process.env.PATH ?? "");
      const shown = (yield* cli(root, ["session", "show", sessionId])) as {
        readonly session: { readonly revision: string };
      };
      const sent = (yield* cli(root, [
        "session",
        "command",
        "send",
        sessionId,
        "compact",
        "--expected-revision",
        shown.session.revision,
        "--yes",
      ])) as { readonly turn: { readonly id: string } };
      const waited = turnWaitResultSchema.parse(
        yield* cli(root, [
          "session",
          "turn",
          "wait",
          sent.turn.id,
          "--timeout",
          "10s",
        ]),
      );
      expect(waited.turns.map((turn) => turn.state)).toEqual(["completed"]);
      const events = (yield* cli(root, [
        "session",
        "events",
        "list",
        "--session",
        sessionId,
        "--limit",
        "32",
      ])) as {
        readonly items: readonly {
          readonly eventType: string;
          readonly payload: unknown;
        }[];
      };
      expect(
        events.items
          .filter((event) => event.eventType === "turn.compacted")
          .map((event) => event.payload),
      ).toEqual([
        expect.objectContaining({ trigger: "manual", turnId: sent.turn.id }),
      ]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  90_000,
);

/**
 * The fake app-server's record of one launch: its arguments, which name the
 * worker MCP for a Session's worker and not for MCP discovery, and its process.
 */
const launchSchema = Schema.Struct({
  argv: Schema.Array(Schema.String),
  pid: Schema.Number,
});
/** The CLI's summary of a turn it sent or interrupted. */
const turnMutationSchema = Schema.Struct({
  state: Schema.String,
  turnId: Schema.String,
});
const turnShownSchema = Schema.Struct({
  turn: Schema.Struct({ state: Schema.String }),
});

/** A CLI call that may wait out the Node's 10 s stop window. */
const slowCli = (root: string, argv: readonly string[]) =>
  Effect.map(
    runInteractionTestCliWith(root, { argv, deadlineMs: 20_000 }),
    interactionCliResult,
  );

/** The state of one turn, read through the built CLI. */
const turnState = (root: string, turnId: string) =>
  Effect.map(
    cli(root, ["session", "turn", "show", turnId]),
    (shown) => Schema.decodeUnknownSync(turnShownSchema)(shown).turn.state,
  );

/** Sends `text` as the Session's next turn through the built CLI. */
const sendTurn = (root: string, sessionId: string, text: string) =>
  Effect.map(
    runInteractionTestCli(
      root,
      ["session", "turn", "send", "--session", sessionId, "--prompt-stdin"],
      text,
    ),
    (output) =>
      Schema.decodeUnknownSync(turnMutationSchema)(interactionCliResult(output))
        .turnId,
  );

/** Whether the process `pid` still runs. */
const running = (pid: number) =>
  Effect.exit(
    Effect.try(() => {
      process.kill(pid, 0);
    }),
  ).pipe(Effect.map(Exit.isSuccess));

/** The stand-in Codex workers the Node launched for a Session, in launch order. */
const workerLaunches = (fs: FileSystem.FileSystem, root: string) =>
  fs.readFileString(join(root, "codex.log.launches")).pipe(
    Effect.map((text) =>
      text
        .trim()
        .split("\n")
        .map((line) => Schema.decodeUnknownSync(launchSchema)(JSON.parse(line)))
        .filter((launch) =>
          launch.argv.some((argument) =>
            argument.startsWith(`mcp_servers.${WORKER_MCP_SERVER}=`),
          ),
        ),
    ),
  );

it.live.skipIf(!nativeHost)(
  "a person's interrupt Codex ignores answers once its worker is gone, and the turn queued behind it runs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-deaf-",
      });
      const sessionId = yield* startCodexSession(
        root,
        process.env.PATH ?? "",
        "deaf-interrupt",
      );
      const hung = yield* sendTurn(root, sessionId, FAKE_CODEX_HANG_MARKER);
      yield* turnState(root, hung).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("200 millis"),
          until: (state) => state === "running",
        }),
        Effect.timeout("10 seconds"),
      );
      const [first] = yield* workerLaunches(fs, root);
      const next = yield* sendTurn(root, sessionId, "Say done.");
      const shown = sessionShowResultSchema.parse(
        yield* cli(root, ["session", "show", sessionId]),
      );
      const asked = yield* Clock.currentTimeMillis;
      const interrupted = Schema.decodeUnknownSync(turnMutationSchema)(
        yield* slowCli(root, [
          "session",
          "turn",
          "interrupt",
          hung,
          "--expected-session-revision",
          shown.session.revision,
        ]),
      );
      expect(interrupted.state).toBe("interrupted");
      expect((yield* Clock.currentTimeMillis) - asked).toBeLessThan(
        TURN_INTERRUPT_DEADLINE_MS,
      );
      expect(yield* running(first?.pid ?? 0)).toBe(false);

      const waited = turnWaitResultSchema.parse(
        yield* slowCli(root, [
          "session",
          "turn",
          "wait",
          next,
          "--timeout",
          "15s",
        ]),
      );
      expect(waited.turns.map((turn) => turn.state)).toEqual(["completed"]);
      expect(yield* turnState(root, hung)).toBe("interrupted");

      expect(yield* workerLaunches(fs, root)).toHaveLength(2);

      const events = sessionEventsListResultSchema.parse(
        yield* cli(root, [
          "session",
          "events",
          "list",
          "--session",
          sessionId,
          "--limit",
          "32",
        ]),
      );
      expect(
        events.items
          .map((event) => event.eventType)
          .filter(
            (type) =>
              type === "turn.interrupted" ||
              type === "session.runtime.recovery.requested",
          ),
      ).toEqual(["turn.interrupted", "session.runtime.recovery.requested"]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  90_000,
);
