import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import type { TerminalReadResult } from "@maiaos/protocol";
import {
  Effect,
  FileSystem,
  Layer,
  Option,
  type PlatformError,
  Schedule,
} from "effect";
import { afterAll, beforeAll, expect } from "vitest";

import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import {
  processResourceLayer,
  ProcessResourceManager,
} from "../../runtime/process/resource/index.js";
import {
  NodeDatabase,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import { keptTerminalRecord } from "../../testing/kept-terminal.js";
import {
  BUILD_TIMEOUT_MILLISECONDS,
  buildHelper,
  type BuiltHelper,
  describeHost,
} from "../../testing/linux-native-host.js";
import {
  profilePaths,
  runGit,
  seedWorkspace,
} from "../../testing/live-terminal-workspace.js";
import {
  keptTerminalDirectory,
  makeKeptTerminalRecords,
} from "../kept/index.js";

import {
  type LiveTerminalRuntimeService,
  makeProfileLiveTerminalRuntime,
} from "./service.js";

/**
 * The real Linux helper under the composition a Node starts with. A Terminal
 * runs a loop that prints a numbered line and its shell's pid. The Node that
 * started it ends, a second Node starts over the same state folder, and the
 * Terminal must still be the same shell, still printing, and so again after a
 * third Node. Each Node ends by closing its scope, as a Node that shuts down does.
 */

const TIMEOUT_MILLISECONDS = 120_000;
const LOOP =
  'N=0; while :; do N=$((N+1)); echo "tick-$N pid-$$"; sleep 0.2; done\n';

let helper: BuiltHelper;
const roots: string[] = [];

beforeAll(async () => {
  helper = await buildHelper();
}, BUILD_TIMEOUT_MILLISECONDS);

afterAll(async () => {
  await Promise.all(
    [helper.root, ...roots].map((root) =>
      rm(root, { force: true, recursive: true }),
    ),
  );
});

type RunningNode = {
  readonly database: NodeDatabaseResource;
  readonly runtime: LiveTerminalRuntimeService;
};

/** A migrated database with one Workspace over a fresh Git repository. */
const prepareProfile = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-restart-"));
  roots.push(root);
  const repository = join(root, "repository");
  await runGit(root, ["init", "--quiet", repository]);
  const paths = profilePaths(root);
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const databases = yield* NodeDatabase;
        yield* Effect.acquireRelease(databases.acquire(paths), (resource) =>
          resource.release.pipe(Effect.orDie),
        );
        yield* Effect.promise(() => seedWorkspace(paths, repository));
      }),
    ).pipe(Effect.provide(NodeDatabase.layer)),
  );
  return paths;
};

/**
 * One start of the Node: its database, its process manager over the real
 * helper and its live Terminal runtime, which takes back what a former Node
 * kept before `use` runs. The Node ends when `use` does.
 */
const runNode = <TValue, TError>(
  paths: ResolvedProfilePaths,
  use: (node: RunningNode) => Effect.Effect<TValue, TError>,
) =>
  processResourceLayer({
    keepTerminals: true,
    nativeProcessHostIdentity: helper.identity,
    nodeExecutablePath: helper.nodeExecutablePath,
  }).pipe(
    Effect.flatMap((manager) =>
      Effect.scoped(
        Effect.gen(function* () {
          const database = yield* Effect.acquireRelease(
            (yield* NodeDatabase).acquire(paths),
            (resource) => resource.release.pipe(Effect.orDie),
          );
          const runtime = yield* makeProfileLiveTerminalRuntime(paths, {
            processResources: { manager: yield* ProcessResourceManager },
            runtime: { inspector: yield* RepositoryInspector },
            storage: { database },
          });
          return yield* use({ database, runtime });
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(NodeDatabase.layer, RepositoryInspector.layer).pipe(
            Layer.provideMerge(manager),
          ),
        ),
      ),
    ),
  );

const keptRecords = (paths: ResolvedProfilePaths) =>
  makeKeptTerminalRecords(keptTerminalDirectory(paths.stateDirectory)).pipe(
    Effect.provide(NodeFileSystem.layer),
  );

const takeControl = Effect.fn("TerminalRestart.takeControl")(function* (
  node: RunningNode,
  terminalId: string,
  label: string,
) {
  const { terminal } = yield* node.database.showTerminal(terminalId);
  const requested = yield* node.runtime.requestController({
    commandId: `command_${label}_request`,
    requestedLeaseDurationMs: 30_000,
    terminalGeneration: 1,
    terminalId,
  });
  if (requested.outcome !== "acknowledged") {
    return yield* Effect.die("The controller request was unknown.");
  }
  const acquired = yield* node.runtime.acquireController({
    commandId: `command_${label}_acquire`,
    controllerRequestId: requested.controllerRequest.id,
    expectedTerminalRevision: terminal.revision,
    terminalGeneration: 1,
    terminalId,
  });
  if (acquired.outcome !== "acknowledged") {
    return yield* Effect.die("The controller acquire was unknown.");
  }
  return {
    controller: {
      epoch: acquired.lease.epoch,
      expiresAt: acquired.lease.expiresAt,
      id: acquired.lease.id,
      revision: acquired.lease.revision,
      terminalGeneration: 1,
      terminalId,
    },
    revision: acquired.receipt.terminalRevision,
  };
});

/** Creates the Terminal, tells it to run the loop, then gives the controller back. `label` keeps each Terminal's command IDs apart. */
const startLoop = Effect.fn("TerminalRestart.startLoop")(function* (
  node: RunningNode,
  label: string,
) {
  const created = yield* node.runtime.create({
    columns: 80,
    commandId: `command_${label}_create`,
    expectedRevision: "0",
    mode: "interactive",
    rows: 24,
    workspaceId: "workspace_live_node",
  });
  if (created.outcome !== "acknowledged") {
    return yield* Effect.die("The Terminal create was unknown.");
  }
  const terminalId = created.terminal.id;
  const { controller, revision } = yield* takeControl(
    node,
    terminalId,
    `${label}_first`,
  );
  const written = yield* node.runtime.write({
    bytesBase64: Buffer.from(LOOP).toString("base64"),
    commandId: `command_${label}_write`,
    controller,
    expectedTerminalRevision: revision,
    inputId: `input_${label}_1`,
    inputSequence: 1,
    terminalId,
  });
  if (written.outcome !== "acknowledged") {
    return yield* Effect.die("The loop write was unknown.");
  }
  const released = yield* node.runtime.releaseController({
    commandId: `command_${label}_release`,
    controller,
    expectedTerminalRevision: written.receipt.terminalRevision,
    terminalId,
  });
  if (released.outcome !== "acknowledged") {
    return yield* Effect.die("The controller release was unknown.");
  }
  return terminalId;
});

const decoded = (page: TerminalReadResult): string =>
  page.items
    .map((chunk) => Buffer.from(chunk.bytesBase64, "base64").toString("utf8"))
    .join("");

type PageRead = {
  readonly cursor: string;
  readonly terminalId: string;
  readonly text: string;
};

const outputFrom = (
  runtime: LiveTerminalRuntimeService,
  read: PageRead,
): Effect.Effect<string, NodeRuntimeError> =>
  runtime
    .read({
      afterChunkCursor: read.cursor,
      limit: 8,
      terminalId: read.terminalId,
    })
    .pipe(
      Effect.flatMap((page) => {
        const text = read.text + decoded(page);
        return page.nextChunkCursor === undefined
          ? Effect.succeed(text)
          : outputFrom(runtime, {
              cursor: page.nextChunkCursor,
              terminalId: read.terminalId,
              text,
            });
      }),
    );

/** Every output chunk the runtime holds for the Terminal, oldest first. */
const outputOf = (
  runtime: LiveTerminalRuntimeService,
  terminalId: string,
): Effect.Effect<string, NodeRuntimeError> =>
  outputFrom(runtime, { cursor: "0", terminalId, text: "" });

type HeldCursors = { readonly head: bigint; readonly oldest: bigint };

/** The newest cursor the Node issued for the Terminal, and the oldest output it holds. */
const heldCursors = (
  runtime: LiveTerminalRuntimeService,
  terminalId: string,
): Effect.Effect<HeldCursors, NodeRuntimeError> =>
  runtime.read({ afterChunkCursor: "0", limit: 1, terminalId }).pipe(
    Effect.map((page) => ({
      head: BigInt(page.headChunkCursor),
      oldest: BigInt(
        page.gap?.oldestAvailableCursor ??
          page.items[0]?.cursor ??
          page.headChunkCursor,
      ),
    })),
  );

type TickLine = { readonly pid: string; readonly tick: number };

/** The whole lines the loop printed. A Terminal ends a line with a carriage return and a line feed. */
const tickLines = (text: string): readonly TickLine[] =>
  [...text.matchAll(/tick-(\d+) pid-(\d+)\r?\n/g)].map((match) => ({
    pid: match[2] ?? "",
    tick: Number(match[1]),
  }));

const waitForTicks = (
  runtime: LiveTerminalRuntimeService,
  terminalId: string,
  count: number,
): Effect.Effect<readonly TickLine[], NodeRuntimeError> =>
  outputOf(runtime, terminalId).pipe(
    Effect.map(tickLines),
    Effect.flatMap((lines) =>
      lines.length >= count
        ? Effect.succeed(lines)
        : Effect.fail(
            makeNodeRuntimeError(
              "deadline_exceeded",
              "The Terminal printed too few lines.",
            ),
          ),
    ),
    Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 300 }),
  );

const alive = (pid: string): boolean => {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
};

/** Whether the process has ended within `attempts` tenths of a second. */
const goneWithin = (pid: string, attempts: number): Effect.Effect<boolean> =>
  Effect.suspend(() =>
    alive(pid) ? Effect.fail("alive" as const) : Effect.void,
  ).pipe(
    Effect.retry({ schedule: Schedule.spaced("100 millis"), times: attempts }),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const shells = (lines: readonly TickLine[]): readonly string[] => [
  ...new Set(lines.map((line) => line.pid)),
];

const lastTick = (lines: readonly TickLine[]): number =>
  Math.max(...lines.map((line) => line.tick));

/** The pid of the process that started `pid`: for a Terminal's shell, the helper that holds it. */
const parentOf = (
  pid: string,
): Effect.Effect<string, PlatformError.PlatformError> =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fileSystem) =>
      fileSystem.readFileString(`/proc/${pid}/stat`),
    ),
    Effect.map(
      (stat) => stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1] ?? "",
    ),
    Effect.provide(NodeFileSystem.layer),
  );

/** Closes the Terminal through its controller, as a person at the Terminal would. */
const closeLoop = Effect.fn("TerminalRestart.closeLoop")(function* (
  node: RunningNode,
  terminalId: string,
  label: string,
) {
  const { controller, revision } = yield* takeControl(node, terminalId, label);
  return yield* node.runtime.close({
    commandId: `command_${label}_close`,
    controller,
    expectedTerminalRevision: revision,
    terminalId,
  });
});

const waitForDisconnected = (node: RunningNode, terminalId: string) =>
  node.database.showTerminal(terminalId).pipe(
    Effect.flatMap(({ terminal }) =>
      terminal.state === "disconnected"
        ? Effect.succeed(terminal)
        : Effect.fail(
            makeNodeRuntimeError(
              "deadline_exceeded",
              "The Terminal did not end.",
            ),
          ),
    ),
    Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 300 }),
  );

describeHost("A Terminal across restarts of its Node", () => {
  it.live(
    "keeps its shell and its output through two restarts, and its Node closes it",
    () =>
      Effect.gen(function* () {
        const paths = yield* Effect.promise(prepareProfile);
        const records = yield* keptRecords(paths);

        const first = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const terminalId = yield* startLoop(node, "restart");
            const lines = yield* waitForTicks(node.runtime, terminalId, 2);
            return {
              cursors: yield* heldCursors(node.runtime, terminalId),
              lines,
              terminalId,
            };
          }),
        );
        const [shell] = shells(first.lines);
        if (shell === undefined) {
          return yield* Effect.die("The first Node saw no shell.");
        }
        expect({
          recorded: yield* records.ids,
          shellsSeen: shells(first.lines),
          stillRunning: alive(shell),
        }).toEqual({
          recorded: [first.terminalId],
          shellsSeen: [shell],
          stillRunning: true,
        });

        const second = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const { terminal } = yield* node.database.showTerminal(
              first.terminalId,
            );
            const lines = yield* waitForTicks(
              node.runtime,
              first.terminalId,
              2,
            );
            return {
              cursors: yield* heldCursors(node.runtime, first.terminalId),
              lines,
              state: terminal.state,
            };
          }),
        );
        expect({
          newer: second.lines.every(
            (line) => line.tick > lastTick(first.lines),
          ),
          numberedAbove: second.cursors.oldest > first.cursors.head,
          shellsSeen: shells(second.lines),
          state: second.state,
        }).toEqual({
          newer: true,
          numberedAbove: true,
          shellsSeen: [shell],
          state: "running",
        });

        const closed = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const lines = yield* waitForTicks(
              node.runtime,
              first.terminalId,
              2,
            );
            const cursors = yield* heldCursors(node.runtime, first.terminalId);
            const { controller, revision } = yield* takeControl(
              node,
              first.terminalId,
              "restart_last",
            );
            const result = yield* node.runtime.close({
              commandId: "command_restart_close",
              controller,
              expectedTerminalRevision: revision,
              terminalId: first.terminalId,
            });
            return { cursors, lines, result };
          }),
        );
        expect({
          newer: closed.lines.every(
            (line) => line.tick > lastTick(second.lines),
          ),
          numberedAbove: closed.cursors.oldest > second.cursors.head,
          outcome: closed.result.outcome,
          recorded: yield* records.ids,
          shellGone: yield* goneWithin(shell, 50),
          shellsSeen: shells(closed.lines),
        }).toEqual({
          newer: true,
          numberedAbove: true,
          outcome: "acknowledged",
          recorded: [],
          shellGone: true,
          shellsSeen: [shell],
        });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "removes the record of a Terminal its database no longer holds as running",
    () =>
      Effect.gen(function* () {
        const paths = yield* Effect.promise(prepareProfile);
        const records = yield* keptRecords(paths);
        const ended = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const terminalId = yield* startLoop(node, "restart");
            const { controller, revision } = yield* takeControl(
              node,
              terminalId,
              "restart_stale",
            );
            yield* node.runtime.close({
              commandId: "command_restart_stale_close",
              controller,
              expectedTerminalRevision: revision,
              terminalId,
            });
            return terminalId;
          }),
        );
        yield* records.write(ended, keptTerminalRecord(ended));
        yield* records.write(
          "terminal_unknown",
          keptTerminalRecord("terminal_unknown"),
        );

        const state = yield* runNode(paths, (node) =>
          node.database.showTerminal(ended),
        );
        expect({
          recorded: yield* records.ids,
          state: state.terminal.state,
        }).toEqual({ recorded: [], state: "exited" });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "ends only the Terminal whose helper is killed, and the Node keeps serving",
    () =>
      Effect.gen(function* () {
        const paths = yield* Effect.promise(prepareProfile);
        const records = yield* keptRecords(paths);
        const outcome = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const lostId = yield* startLoop(node, "lost");
            const keptId = yield* startLoop(node, "kept");
            const lostLines = yield* waitForTicks(node.runtime, lostId, 2);
            const keptLines = yield* waitForTicks(node.runtime, keptId, 2);
            const [lostShell] = shells(lostLines);
            const [keptShell] = shells(keptLines);
            if (lostShell === undefined || keptShell === undefined) {
              return yield* Effect.die("A Terminal printed no shell.");
            }
            const lostHelper = yield* parentOf(lostShell);
            const keptHelper = yield* parentOf(keptShell);
            process.kill(Number(lostHelper), "SIGKILL");
            const lost = yield* waitForDisconnected(node, lostId);
            const failed = yield* node.runtime.failure.pipe(
              Effect.timeoutOption("500 millis"),
            );
            const keptAfter = yield* waitForTicks(
              node.runtime,
              keptId,
              keptLines.length + 2,
            );
            const afterId = yield* startLoop(node, "after");
            const afterLines = yield* waitForTicks(node.runtime, afterId, 2);
            const facts = {
              afterPrints: afterLines.length >= 2,
              helpersDiffer: lostHelper !== keptHelper,
              keptPrintsOn: keptAfter.length >= keptLines.length + 2,
              keptShellAlive: alive(keptShell),
              recorded: [...(yield* records.ids)].sort(),
              serving: Option.isNone(failed),
            };
            yield* closeLoop(node, keptId, "kept_end");
            yield* closeLoop(node, afterId, "after_end");
            return { afterId, facts, keptId, lost };
          }),
        );

        expect(outcome.lost).toMatchObject({
          cleanup: { state: "unknown" },
          state: "disconnected",
        });
        expect(outcome.facts).toEqual({
          afterPrints: true,
          helpersDiffer: true,
          keptPrintsOn: true,
          keptShellAlive: true,
          recorded: [outcome.afterId, outcome.keptId].sort(),
          serving: true,
        });
        expect(yield* records.ids).toEqual([]);
      }),
    TIMEOUT_MILLISECONDS,
  );
});
