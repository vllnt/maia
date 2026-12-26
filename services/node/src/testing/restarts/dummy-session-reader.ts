import { fileURLToPath } from "node:url";

import type { TerminalReadResult } from "@maiaos/protocol";
import { Effect, Schedule } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/**
 * A reader of the dummy Session's output (`scripts/update/dummy-session.mjs`):
 * it reads a Terminal's chunks by cursor from whatever Node serves them, keeps
 * the text and the first gap the Node reported, and judges the text with the
 * oracle the script exports. The upgrade suite and the Terminal adoption tests
 * share it.
 */

/** The program of the upgrade suite: numbered lines, one per interval, and the oracle that judges what a reader saw. */
export const DUMMY_SESSION = fileURLToPath(
  new URL("../../../../../scripts/update/dummy-session.mjs", import.meta.url),
);

/** What a reader needs of a Node: one page of a Terminal's chunks after a cursor. */
export type TerminalPages<TError> = {
  readonly read: (parameters: {
    readonly afterChunkCursor: string;
    readonly limit: number;
    readonly terminalId: string;
  }) => Effect.Effect<TerminalReadResult, TError>;
};

export const decoded = (page: TerminalReadResult): string =>
  page.items
    .map((chunk) => Buffer.from(chunk.bytesBase64, "base64").toString("utf8"))
    .join("");

type OutputVerdict = { readonly detail: string; readonly kind: string };
type EvaluateOutput = (
  text: string,
  run: { readonly id: string; readonly lines: number },
  options: { readonly final: boolean },
) => OutputVerdict;

type DummySession = {
  readonly evaluateOutput: EvaluateOutput;
  /** The `pid.starttime` of a process, as the program prints it. */
  readonly processIdentity: (pid: number) => string;
};

const isEvaluateOutput = (value: unknown): value is EvaluateOutput =>
  typeof value === "function";

const isProcessIdentity = (
  value: unknown,
): value is DummySession["processIdentity"] => typeof value === "function";

/** The script that writes the output, loaded for the oracle and the process identity it also exports. */
export const loadDummySession: Effect.Effect<DummySession> = Effect.promise(
  async () => {
    const loaded: unknown = await import(DUMMY_SESSION);
    if (
      typeof loaded === "object" &&
      loaded !== null &&
      "evaluateOutput" in loaded &&
      isEvaluateOutput(loaded.evaluateOutput) &&
      "processIdentity" in loaded &&
      isProcessIdentity(loaded.processIdentity)
    ) {
      return {
        evaluateOutput: loaded.evaluateOutput,
        processIdentity: loaded.processIdentity,
      };
    }
    throw new TypeError("The dummy session has no oracle.");
  },
);

/** The oracle of the upgrade suite. */
export const loadOracle: Effect.Effect<EvaluateOutput> = Effect.map(
  loadDummySession,
  ({ evaluateOutput }) => evaluateOutput,
);

/** A reader's state: the text it read, the cursor to go on from, the first gap the Node reported and the first chunk the Node sent after the cursor it started from. */
export type Read = {
  readonly cursor: string;
  readonly firstCursor?: string;
  readonly gap: TerminalReadResult["gap"];
  readonly terminalId: string;
  readonly text: string;
};

export const readerAfter = (terminalId: string, cursor = "0"): Read => ({
  cursor,
  gap: undefined,
  terminalId,
  text: "",
});

/** Reads from the reader's cursor to the newest output the Node holds. */
export const readFrom = <TError>(
  pages: TerminalPages<TError>,
  reader: Read,
): Effect.Effect<Read, TError> =>
  pages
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
          : readFrom(pages, next);
      }),
    );

export const notYet = (): NodeRuntimeError =>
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
export const readUntilShown = <TError>(
  pages: TerminalPages<TError>,
  reader: Read,
  shown: (text: string) => boolean,
): Effect.Effect<Read, NodeRuntimeError | TError> =>
  readFrom(pages, reader).pipe(
    Effect.flatMap((read) =>
      shown(read.text) ? Effect.succeed(read) : Effect.fail(notYet()),
    ),
    Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 400 }),
  );

/** The numbered lines of the dummy program, counted. */
export const numberedLineCount = (text: string): number =>
  (text.match(/^L\d{6} /gm) ?? []).length;

/** What the dummy program wrote: from its READY line to the end of its DONE line, with the carriage returns a Terminal adds taken out. */
export const programOutput = (text: string): string => {
  const plain = text.replaceAll("\r\n", "\n");
  const start = Math.max(plain.indexOf("READY "), 0);
  const done = plain.indexOf("\nDONE ", start);
  return done < 0
    ? plain.slice(start)
    : plain.slice(start, plain.indexOf("\n", done + 1) + 1);
};
