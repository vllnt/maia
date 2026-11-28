import { nextCompactId } from "@maiaos/client-core/id-generator";
import type { LiveTerminalSession, Terminal } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import {
  type Connection,
  type Fault,
  FAULT_MESSAGES,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { TerminalWrite } from "../../preview-shell/dock";

import { appendOutput, inputOf, plainOf, textOfChunk } from "./output";

/** The most terminals one `terminal.list` page returns. */
const TERMINAL_PAGE = 100;
/** The most chunks one `terminal.read` page returns. */
const CHUNK_PAGE = 8;
/** Chunk pages one read follows; the next read goes on from where it stopped. */
const MAX_CHUNK_PAGES = 8;
/** The most bytes one `terminal.input.write` takes. */
const MAX_INPUT_BYTES = 32 * 1024;
/** The longest controller lease the Node grants: one write holds it far shorter. */
const LEASE_MS = 30_000;

/** What the page holds of one terminal's output: the text, and the cursor the next read starts after. */
type OutputLog = { readonly after: string; readonly output: string };

/** The output each followed terminal showed, so a refresh reads the new chunks alone. */
export type TerminalCache = Ref.Ref<ReadonlyMap<string, OutputLog>>;

export const makeTerminalCache = (): TerminalCache =>
  Ref.makeUnsafe<ReadonlyMap<string, OutputLog>>(new Map());

/** What the Node holds for a Session's terminal, before the pane words it. */
export type TerminalFound =
  | { readonly kind: "none"; readonly workspaceId: string }
  | {
      readonly kind: "ready";
      readonly output: string;
      readonly terminal: LiveTerminalSession;
    }
  | {
      readonly kind: "unavailable";
      readonly platform: string;
      readonly terminalId: string;
    };

const newestFirst = (left: Terminal, right: Terminal) =>
  right.createdAt.localeCompare(left.createdAt);

/** The terminal the pane follows: the newest running one, else the newest. */
const terminalOf = (items: readonly Terminal[]): Terminal | undefined => {
  const ordered = items.toSorted(newestFirst);
  return ordered.find(({ state }) => state === "running") ?? ordered[0];
};

/** The chunks after `log`, page by page, until the Node has no more or `MAX_CHUNK_PAGES` pages. */
const readOutput = (
  terminalId: string,
  log: OutputLog,
  page = 0,
): Effect.Effect<OutputLog, Fault, Connection> =>
  readNode((client, options) =>
    client.readTerminal(
      { afterChunkCursor: log.after, limit: CHUNK_PAGE, terminalId },
      options,
    ),
  ).pipe(
    Effect.flatMap(({ items, nextChunkCursor }) => {
      const next: OutputLog = {
        after: nextChunkCursor ?? items.at(-1)?.cursor ?? log.after,
        output: appendOutput(
          log.output,
          plainOf(
            items.map(({ bytesBase64 }) => textOfChunk(bytesBase64)).join(""),
          ),
        ),
      };
      return nextChunkCursor === undefined ||
        items.length === 0 ||
        page + 1 >= MAX_CHUNK_PAGES
        ? Effect.succeed(next)
        : readOutput(terminalId, next, page + 1);
    }),
  );

const EMPTY_LOG: OutputLog = { after: "0", output: "" };

/**
 * The terminal of a Session's working copy and its output: the Session's
 * working copy (`session.show`), its terminals (`terminal.list`), then the
 * chunks of the one it follows after those it already holds (`terminal.read`).
 */
export const readSessionTerminal = (cache: TerminalCache, sessionId: string) =>
  Effect.gen(function* () {
    const { session } = yield* readNode((client, options) =>
      client.showSession({ sessionId }, options),
    );
    const { items } = yield* readNode((client, options) =>
      client.listTerminals(
        {
          afterCursor: "0",
          limit: TERMINAL_PAGE,
          workspaceId: session.workspaceId,
        },
        options,
      ),
    );
    const terminal = terminalOf(items);
    if (terminal === undefined)
      return { kind: "none", workspaceId: session.workspaceId } as const;
    if (terminal.state === "unavailable")
      return {
        kind: "unavailable",
        platform: terminal.unavailability.platform,
        terminalId: terminal.id,
      } as const;
    const held = (yield* Ref.get(cache)).get(terminal.id) ?? EMPTY_LOG;
    const log = yield* readOutput(terminal.id, held);
    yield* Ref.update(cache, (logs) => new Map([...logs, [terminal.id, log]]));
    return { kind: "ready", output: log.output, terminal } as const;
  }) satisfies Effect.Effect<TerminalFound, Fault, Connection>;

/** What the confirmation repeats: the line, and the terminal as the Node holds it now. */
export type WritePreview = {
  readonly request: TerminalWrite;
  readonly terminal: Terminal;
};

/** Reads the terminal the line goes to (`terminal.show`), so the confirmation names it as it stands. */
export const previewWrite = (
  request: TerminalWrite,
): Effect.Effect<WritePreview, WriteFailure, Connection> =>
  readNode((client, options) =>
    client.showTerminal({ terminalId: request.terminalId }, options),
  ).pipe(
    Effect.map(({ terminal }) => ({ request, terminal })),
    Effect.mapError((fault): WriteFailure => ({ text: FAULT_MESSAGES[fault] })),
  );

/** The Node took a write but did not say whether the terminal got it. */
const UNKNOWN: WriteFailure = {
  text: "The Node did not say whether the terminal got the line. Read the terminal before you send it again.",
};

type Acknowledged<TResult> = Extract<
  TResult,
  { readonly outcome: "acknowledged" }
>;

const isAcknowledged = <TResult extends { readonly outcome: string }>(
  result: TResult,
): result is Acknowledged<TResult> => result.outcome === "acknowledged";

/** A result the Node acknowledged, or the failure that says the outcome is unknown. */
const acknowledged = <TResult extends { readonly outcome: string }>(
  result: TResult,
): Effect.Effect<Acknowledged<TResult>, WriteFailure> =>
  isAcknowledged(result) ? Effect.succeed(result) : Effect.fail(UNKNOWN);

/** Why the Node did not hand this page the terminal's controls. */
const notReadyText = (
  request:
    | { readonly position: number; readonly state: "pending" }
    | { readonly reason: string; readonly state: "denied" },
): string =>
  request.state === "pending"
    ? `Another client controls this terminal; this page is number ${String(request.position)} in line. Try again once it lets go.`
    : `The Node did not hand this page the terminal's controls (${request.reason}).`;

/** What the person sees once the Node took the line. */
export type WriteReceipt = {
  readonly acceptedBytes: number;
  readonly receiptId: string;
};

/** The terminal a write targets, at the generation the Node showed. */
type Target = {
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

/** The controls this page holds: the lease's fence, and the terminal revision its receipt left. */
type Controls = {
  readonly controller: LiveTerminalControllerFence;
  readonly revision: string;
};

type LiveTerminalControllerFence = {
  readonly epoch: string;
  readonly expiresAt: string;
  readonly id: string;
  readonly revision: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

/** Asks for the terminal's controls (`terminal.controller.request`); the Node makes the request ready when nobody else holds them. */
const askControls = (target: Target) =>
  writeNode((client, { commandId, options }) =>
    client.requestTerminalController(
      { ...target, commandId, requestedLeaseDurationMs: LEASE_MS },
      options,
    ),
  ).pipe(
    Effect.flatMap(acknowledged),
    Effect.flatMap(({ controllerRequest, receipt }) =>
      controllerRequest.state === "ready"
        ? Effect.succeed({
            controllerRequestId: controllerRequest.id,
            revision: receipt.terminalRevision,
          })
        : Effect.fail({ text: notReadyText(controllerRequest) }),
    ),
  );

/** The fence of a granted lease, and the terminal revision its receipt left. */
const controlsOf = ({
  lease: { epoch, expiresAt, id, revision, terminalGeneration, terminalId },
  receipt,
}: {
  readonly lease: LiveTerminalControllerFence;
  readonly receipt: { readonly terminalRevision: string };
}): Controls => ({
  controller: {
    epoch,
    expiresAt,
    id,
    revision,
    terminalGeneration,
    terminalId,
  },
  revision: receipt.terminalRevision,
});

/** Takes the controls of a ready request, and gives the lease's fence. */
const takeControls = (target: Target) =>
  Effect.flatMap(askControls(target), ({ controllerRequestId, revision }) =>
    writeNode((client, { commandId, options }) =>
      client.acquireTerminalController(
        {
          ...target,
          commandId,
          controllerRequestId,
          expectedTerminalRevision: revision,
        },
        options,
      ),
    ),
  ).pipe(Effect.flatMap(acknowledged), Effect.map(controlsOf));

/** Writes the line as input 1 of the lease (`terminal.input.write`). */
const writeLine = (
  terminalId: string,
  { controller, revision }: Controls,
  bytesBase64: string,
) =>
  Effect.flatMap(nextCompactId("input"), (inputId) =>
    writeNode((client, { commandId, options }) =>
      client.writeTerminalInput(
        {
          bytesBase64,
          commandId,
          controller,
          expectedTerminalRevision: revision,
          inputId,
          inputSequence: 1,
          terminalId,
        },
        options,
      ),
    ),
  ).pipe(Effect.flatMap(acknowledged));

/** Lets go of the controls (`terminal.controller.release`); a lease the Node keeps lapses on its own. */
const letGo = (
  terminalId: string,
  { controller }: Controls,
  revision: string,
) =>
  writeNode((client, { commandId, options }) =>
    client.releaseTerminalController(
      { commandId, controller, expectedTerminalRevision: revision, terminalId },
      options,
    ),
  ).pipe(Effect.ignore);

/** Whether the line is longer than one write takes. */
const tooLong = (bytesBase64: string): boolean =>
  (bytesBase64.length / 4) * 3 > MAX_INPUT_BYTES;

/** Writes the line with the controls taken, then lets go whatever the write answered. */
const sendWith = (
  terminalId: string,
  controls: Controls,
  bytesBase64: string,
) =>
  Effect.gen(function* () {
    const written = yield* Effect.result(
      writeLine(terminalId, controls, bytesBase64),
    );
    const left =
      written._tag === "Success"
        ? written.success.receipt.terminalRevision
        : controls.revision;
    yield* letGo(terminalId, controls, left);
    if (written._tag === "Failure") return yield* Effect.fail(written.failure);
    const { acceptedBytes, receipt } = written.success;
    return { acceptedBytes, receiptId: receipt.receiptId };
  });

/**
 * Sends the confirmed line: takes the terminal's controls, writes the line,
 * and lets go whatever the write answered. Each step names the terminal
 * revision the previous receipt gave.
 */
export const confirmWrite = ({
  request,
  terminal,
}: WritePreview): Effect.Effect<WriteReceipt, WriteFailure, Connection> =>
  Effect.gen(function* () {
    if (terminal.state !== "running")
      return yield* Effect.fail({
        text: `The terminal is ${terminal.state}, so it takes no input.`,
      });
    const bytesBase64 = inputOf(request.text);
    if (tooLong(bytesBase64))
      return yield* Effect.fail({
        text: "The line is longer than a terminal takes at once (32 KiB).",
      });
    const controls = yield* takeControls({
      terminalGeneration: terminal.generation,
      terminalId: terminal.id,
    });
    return yield* sendWith(terminal.id, controls, bytesBase64);
  });
