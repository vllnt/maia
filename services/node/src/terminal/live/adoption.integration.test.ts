import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import type { TerminalReadResult } from "@maiaos/protocol";
import {
  Effect,
  FileSystem,
  Layer,
  Logger,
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
/** The program of the upgrade suite: numbered lines, one per interval, and the oracle that judges what a reader saw. */
const DUMMY_SESSION = fileURLToPath(
  new URL("../../../../../scripts/update/dummy-session.mjs", import.meta.url),
);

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

/** Creates the Terminal, tells it to run `command` (the loop by default), then gives the controller back. `label` keeps each Terminal's command IDs apart. */
const startLoop = Effect.fn("TerminalRestart.startLoop")(function* (
  node: RunningNode,
  label: string,
  command: string = LOOP,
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
    bytesBase64: Buffer.from(command).toString("base64"),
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

/** Whether every tick of `earlier` shows again in `lines`. */
const holdsAll = (
  lines: readonly TickLine[],
  earlier: readonly TickLine[],
): boolean =>
  earlier.every((line) => lines.some((seen) => seen.tick === line.tick));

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

type OutputVerdict = { readonly kind: string };
type EvaluateOutput = (
  text: string,
  run: { readonly id: string; readonly lines: number },
  options: { readonly final: boolean },
) => OutputVerdict;

const isEvaluateOutput = (value: unknown): value is EvaluateOutput =>
  typeof value === "function";

/** The oracle of the upgrade suite, loaded from the script that also writes the output it judges. */
const loadOracle: Effect.Effect<EvaluateOutput> = Effect.promise(async () => {
  const loaded: unknown = await import(DUMMY_SESSION);
  if (
    typeof loaded === "object" &&
    loaded !== null &&
    "evaluateOutput" in loaded &&
    isEvaluateOutput(loaded.evaluateOutput)
  ) {
    return loaded.evaluateOutput;
  }
  throw new TypeError("The dummy session has no oracle.");
});

/** A reader's state: the text it read, the cursor to go on from, the first gap the Node reported and the first chunk the Node sent after the cursor it started from. */
type Read = {
  readonly cursor: string;
  readonly firstCursor?: string;
  readonly gap: TerminalReadResult["gap"];
  readonly terminalId: string;
  readonly text: string;
};

const readerAfter = (terminalId: string, cursor = "0"): Read => ({
  cursor,
  gap: undefined,
  terminalId,
  text: "",
});

/** Reads from the reader's cursor to the newest output the Node holds. */
const readFrom = (
  runtime: LiveTerminalRuntimeService,
  reader: Read,
): Effect.Effect<Read, NodeRuntimeError> =>
  runtime
    .read({
      afterChunkCursor: reader.cursor,
      limit: 8,
      terminalId: reader.terminalId,
    })
    .pipe(
      Effect.flatMap((page) => {
        const firstCursor = reader.firstCursor ?? page.items[0]?.cursor;
        const next: Read = {
          ...reader,
          cursor: page.nextChunkCursor ?? page.headChunkCursor,
          ...(firstCursor === undefined ? {} : { firstCursor }),
          gap: reader.gap ?? page.gap,
          text: reader.text + decoded(page),
        };
        return page.nextChunkCursor === undefined
          ? Effect.succeed(next)
          : readFrom(runtime, next);
      }),
    );

const notYet = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "deadline_exceeded",
    "The Terminal has not printed what the test waits for.",
  );

/**
 * Reads on from the reader's cursor until its text shows what the test waits
 * for. A read that fails goes again: the Node numbers the replayed output as
 * it takes it in, so a cursor in the replay can be ahead of the Node for a
 * moment.
 */
const readUntilShown = (
  runtime: LiveTerminalRuntimeService,
  reader: Read,
  shown: (text: string) => boolean,
): Effect.Effect<Read, NodeRuntimeError> =>
  readFrom(runtime, reader).pipe(
    Effect.flatMap((read) =>
      shown(read.text) ? Effect.succeed(read) : Effect.fail(notYet()),
    ),
    Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 400 }),
  );

/** Waits until the newest chunks the Node holds show the marker. */
const newestChunksShow = (
  runtime: LiveTerminalRuntimeService,
  terminalId: string,
  marker: string,
): Effect.Effect<void, NodeRuntimeError> =>
  heldCursors(runtime, terminalId).pipe(
    Effect.flatMap(({ head }) =>
      runtime.read({
        afterChunkCursor: String(head > 6n ? head - 6n : 0n),
        limit: 8,
        terminalId,
      }),
    ),
    Effect.flatMap((page) =>
      decoded(page).includes(marker) ? Effect.void : Effect.fail(notYet()),
    ),
    Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 600 }),
  );

/** The numbered lines of the dummy program, counted. */
const numberedLineCount = (text: string): number =>
  (text.match(/^L\d{6} /gm) ?? []).length;

/** What the dummy program wrote: from its READY line to the end of its DONE line, with the carriage returns a Terminal adds taken out. */
const programOutput = (text: string): string => {
  const plain = text.replaceAll("\r\n", "\n");
  const start = Math.max(plain.indexOf("READY "), 0);
  const done = plain.indexOf("\nDONE ", start);
  return done < 0
    ? plain.slice(start)
    : plain.slice(start, plain.indexOf("\n", done + 1) + 1);
};

/** The flood's line numbers, in the order the text shows them. */
const floodNumbers = (text: string): readonly number[] =>
  [...text.matchAll(/^F(\d{5,}) /gm)].map((match) => Number(match[1]));

const countsUp = (numbers: readonly number[]): boolean =>
  numbers.every(
    (value, index) => index === 0 || value === (numbers[index - 1] ?? 0) + 1,
  );

/**
 * The shell's loop that prints numbered lines of 1,008 bytes, eight at a time
 * with a pause. A Node that reads at its own pace never holds more of them
 * than the budget the helper keeps, so a flood tests the replay, not the
 * Node's reading speed.
 */
const floodLines = (from: number, to: number): string =>
  `for n in $(seq ${String(from)} ${String(to)}); do printf 'F%05d %01000d\\n' $n 0; [ $((n % 8)) -eq 0 ] && sleep 0.05; done`;

/** A log part as text: a log's details are a map, which `String` would hide. */
const describedPart = (part: unknown): string =>
  part instanceof Map ? JSON.stringify([...part]) : String(part);

/** Types the second line a person sends after the Node took the Terminal back, waits for its answer, then closes the Terminal. `after` starts at the newest output. */
const typeThenClose = Effect.fn("TerminalRestart.typeThenClose")(function* (
  node: RunningNode,
  after: Read,
) {
  const { controller, revision } = yield* takeControl(
    node,
    after.terminalId,
    "unpaced",
  );
  const written = yield* node.runtime.write({
    bytesBase64: Buffer.from("echo TYPED-$((6*7))\n").toString("base64"),
    commandId: "command_unpaced_typed_write",
    controller,
    expectedTerminalRevision: revision,
    inputId: "input_unpaced_2",
    inputSequence: 2,
    terminalId: after.terminalId,
  });
  if (written.outcome !== "acknowledged") {
    return yield* Effect.die("The typed line was unknown.");
  }
  const answered = yield* readUntilShown(node.runtime, after, (text) =>
    text.includes("TYPED-42"),
  );
  const closed = yield* node.runtime.close({
    commandId: "command_unpaced_close",
    controller,
    expectedTerminalRevision: written.receipt.terminalRevision,
    terminalId: after.terminalId,
  });
  return {
    answered: answered.text.includes("TYPED-42"),
    closed: closed.outcome,
  };
});

/** The lines of the unpaced flood: more than the Node's scrollback holds, so the oldest lines have dropped out by the end. */
const UNPACED_LINES = 200_000;

/** A program that prints numbered lines as fast as the Terminal takes them, with no pause. */
const unpacedFlood = `seq -f 'F%05.0f flood line' 1 ${String(UNPACED_LINES)}`;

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
              first.lines.length + 2,
            );
            return {
              cursors: yield* heldCursors(node.runtime, first.terminalId),
              lines,
              state: terminal.state,
            };
          }),
        );
        expect({
          goesOn: lastTick(second.lines) > lastTick(first.lines),
          holdsTheEarlierLines: holdsAll(second.lines, first.lines),
          keepsTheCursors: second.cursors.oldest === first.cursors.oldest,
          shellsSeen: shells(second.lines),
          state: second.state,
        }).toEqual({
          goesOn: true,
          holdsTheEarlierLines: true,
          keepsTheCursors: true,
          shellsSeen: [shell],
          state: "running",
        });

        const closed = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const lines = yield* waitForTicks(
              node.runtime,
              first.terminalId,
              second.lines.length + 2,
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
          goesOn: lastTick(closed.lines) > lastTick(second.lines),
          holdsTheEarlierLines: holdsAll(closed.lines, second.lines),
          keepsTheCursors: closed.cursors.oldest === second.cursors.oldest,
          outcome: closed.result.outcome,
          recorded: yield* records.ids,
          shellGone: yield* goneWithin(shell, 50),
          shellsSeen: shells(closed.lines),
        }).toEqual({
          goesOn: true,
          holdsTheEarlierLines: true,
          keepsTheCursors: true,
          outcome: "acknowledged",
          recorded: [],
          shellGone: true,
          shellsSeen: [shell],
        });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "reads on from the cursor of an earlier Node through two restarts: the program's output is whole",
    () =>
      Effect.gen(function* () {
        const evaluateOutput = yield* loadOracle;
        const paths = yield* Effect.promise(prepareProfile);
        const run = { id: "continuity", lines: 90 };
        const command = `'${process.execPath}' '${DUMMY_SESSION}' terminal ${run.id} ${String(run.lines)} 100\n`;
        /** The reader stops while the program goes on, so the Node ends with output nobody read. */
        const readerPauses = Effect.sleep("400 millis");

        const first = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const terminalId = yield* startLoop(node, "continuity", command);
            const reader = yield* readUntilShown(
              node.runtime,
              readerAfter(terminalId),
              (text) => numberedLineCount(text) >= 15,
            );
            yield* readerPauses;
            return { reader, terminalId };
          }),
        );
        const second = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const reader = yield* readUntilShown(
              node.runtime,
              first.reader,
              (text) => numberedLineCount(text) >= 45,
            );
            yield* readerPauses;
            return reader;
          }),
        );
        const third = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const reader = yield* readUntilShown(node.runtime, second, (text) =>
              text.includes("\nDONE "),
            );
            yield* closeLoop(node, first.terminalId, "continuity_end");
            return reader;
          }),
        );

        expect({
          gaps: [first.reader.gap, second.gap, third.gap],
          verdict: evaluateOutput(programOutput(third.text), run, {
            final: true,
          }).kind,
        }).toEqual({ gaps: [undefined, undefined, undefined], verdict: "ok" });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "tells a reader whose cursor is older than the helper's tail where the output starts, then reads on without a hole through a flood",
    () =>
      Effect.gen(function* () {
        const paths = yield* Effect.promise(prepareProfile);
        const directory = yield* Effect.promise(() =>
          mkdtemp(join(tmpdir(), "maia-flood-")),
        );
        roots.push(directory);
        const gate = join(directory, "go");
        /** Over the 256 KiB the helper keeps, in two floods: one with a Node attached, one with none. */
        const command = `${floodLines(1, 300)}; echo MID-$((6*7)); while [ ! -e '${gate}' ]; do sleep 0.1; done; ${floodLines(301, 600)}; echo END-$((6*7))\n`;

        const first = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const terminalId = yield* startLoop(node, "flood", command);
            const firstChunk = yield* node.runtime
              .read({ afterChunkCursor: "0", limit: 1, terminalId })
              .pipe(
                Effect.flatMap((page) => {
                  const [chunk] = page.items;
                  return chunk === undefined
                    ? Effect.fail(notYet())
                    : Effect.succeed(chunk.cursor);
                }),
                Effect.retry({
                  schedule: Schedule.spaced("50 millis"),
                  times: 400,
                }),
              );
            yield* newestChunksShow(node.runtime, terminalId, "MID-42");
            return { cursor: firstChunk, terminalId };
          }),
        );
        yield* Effect.promise(() => writeFile(gate, ""));
        yield* Effect.sleep("2 seconds");

        const outcome = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const reader = yield* readUntilShown(
              node.runtime,
              readerAfter(first.terminalId, first.cursor),
              (text) => text.includes("END-42"),
            );
            const failed = yield* node.runtime.failure.pipe(
              Effect.timeoutOption("500 millis"),
            );
            const { terminal } = yield* node.database.showTerminal(
              first.terminalId,
            );
            const closed = yield* closeLoop(
              node,
              first.terminalId,
              "flood_end",
            );
            return { closed, failed, reader, state: terminal.state };
          }),
        );

        const numbers = floodNumbers(outcome.reader.text);
        expect(outcome.closed.outcome).toBe("acknowledged");
        expect({
          gapIsAfterTheCursor:
            BigInt(outcome.reader.gap?.oldestAvailableCursor ?? "0") >
            BigInt(first.cursor) + 1n,
          gapReason: outcome.reader.gap?.reason,
          gapRecovery: outcome.reader.gap?.recovery,
          gapStartsAtTheOldestChunk:
            outcome.reader.gap?.oldestAvailableCursor ===
            outcome.reader.firstCursor,
          noHole: countsUp(numbers),
          reachesTheEnd: numbers.at(-1) === 600,
          serving: Option.isNone(outcome.failed),
          startsAfterTheFirstLine: (numbers[0] ?? 0) > 1,
          state: outcome.state,
        }).toEqual({
          gapIsAfterTheCursor: true,
          gapReason: "cursor_expired",
          gapRecovery: "resync-required",
          gapStartsAtTheOldestChunk: true,
          noHole: true,
          reachesTheEnd: true,
          serving: true,
          startsAfterTheFirstLine: true,
          state: "running",
        });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "survives an unpaced flood a Node takes back: the Node holds the helper back, the Terminal runs on and answers",
    () =>
      Effect.gen(function* () {
        const paths = yield* Effect.promise(prepareProfile);
        const directory = yield* Effect.promise(() =>
          mkdtemp(join(tmpdir(), "maia-flood-")),
        );
        roots.push(directory);
        const gate = join(directory, "go");
        /** The program waits for the gate, so the flood starts while the second Node holds the Terminal. */
        const command = `echo READY-$((6*7)); while [ ! -e '${gate}' ]; do sleep 0.1; done; ${unpacedFlood}; echo END-$((6*7))\n`;

        const first = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            const terminalId = yield* startLoop(node, "unpaced", command);
            const reader = yield* readUntilShown(
              node.runtime,
              readerAfter(terminalId),
              (text) => text.includes("READY-42"),
            );
            return { cursor: reader.cursor, terminalId };
          }),
        );

        const logged: string[] = [];
        const logger = Logger.make(({ message }) => {
          logged.push(
            Array.isArray(message)
              ? message.map(describedPart).join(" ")
              : String(message),
          );
        });
        const outcome = yield* runNode(paths, (node) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => writeFile(gate, ""));
            /** A Terminal that ends under the flood ends the wait at once, with a different word. */
            const flooded = yield* Effect.race(
              newestChunksShow(node.runtime, first.terminalId, "END-42").pipe(
                Effect.as("reached the end" as const),
              ),
              waitForDisconnected(node, first.terminalId).pipe(
                Effect.as("disconnected" as const),
              ),
            );
            const reader = yield* readFrom(
              node.runtime,
              readerAfter(first.terminalId, first.cursor),
            );
            const failed = yield* node.runtime.failure.pipe(
              Effect.timeoutOption("500 millis"),
            );
            const { terminal } = yield* node.database.showTerminal(
              first.terminalId,
            );
            const typed =
              terminal.state === "running"
                ? yield* typeThenClose(
                    node,
                    readerAfter(first.terminalId, reader.cursor),
                  )
                : { answered: false, closed: "not asked" };
            return { ...typed, failed, flooded, reader, state: terminal.state };
          }),
        ).pipe(Effect.provide(Logger.layer([logger])));

        const numbers = floodNumbers(outcome.reader.text);
        expect({
          answered: outcome.answered,
          closed: outcome.closed,
          flooded: outcome.flooded,
          gapReason: outcome.reader.gap?.reason,
          gapStartsAtTheOldestChunk:
            outcome.reader.gap?.oldestAvailableCursor ===
            outcome.reader.firstCursor,
          helperLost: logged.filter((line) =>
            line.includes("maia.node.terminal_helper_lost"),
          ),
          noHole: countsUp(numbers),
          reachesTheEnd: numbers.at(-1) === UNPACED_LINES,
          serving: Option.isNone(outcome.failed),
          startsAfterTheFirstLine: (numbers[0] ?? 0) > 1,
          state: outcome.state,
        }).toEqual({
          answered: true,
          closed: "acknowledged",
          flooded: "reached the end",
          gapReason: "cursor_expired",
          gapStartsAtTheOldestChunk: true,
          helperLost: [],
          noHole: true,
          reachesTheEnd: true,
          serving: true,
          startsAfterTheFirstLine: true,
          state: "running",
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
