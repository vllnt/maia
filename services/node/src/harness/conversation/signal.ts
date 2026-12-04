import { Effect } from "effect";

/** What a harness reported about its running turn; the activity module's `TurnSignal` has the same members. */
type TurnSignal = "compacting" | "rate_limited" | "unknown";

/**
 * What one harness frame says about the running turn. `set` records a signal;
 * `clear` removes that signal alone, so a frame that ends compaction never
 * clears a rate limit. `compacted` marks the frame that ends a compaction:
 * the conversation's earlier context is now a summary. `name` is the frame's
 * own status text, which an unreadable value carries.
 */
export type TurnSignalReport =
  | { readonly clear: TurnSignal; readonly compacted?: true }
  | { readonly name?: string; readonly set: TurnSignal };

/** Where an adapter reports a frame's signal for a turn; a runtime without signals gets none. */
export type TurnSignalSink = (turnId: string, report: TurnSignalReport) => void;

const MAX_LOGGED_NAMES = 32;
const MAX_NAME_LENGTH = 64;

const keyOf = (turnId: string, report: TurnSignalReport): string =>
  "set" in report
    ? `${turnId}:set:${report.set}`
    : `${turnId}:clear:${report.clear}`;

type Runner = (effect: Effect.Effect<void>) => unknown;

/** Logs an unreadable status name once, for at most 32 names per Session. */
const logNameOnce = (
  run: Runner,
  names: Set<string>,
  report: TurnSignalReport,
): void => {
  if (!("set" in report) || report.name === undefined) return;
  const name = report.name.slice(0, MAX_NAME_LENGTH);
  if (names.size >= MAX_LOGGED_NAMES || names.has(name)) return;
  names.add(name);
  run(
    Effect.logWarning(
      "maia.node.turn_signal_unknown",
      new Map([["name", name]]),
    ),
  );
};

/** The one turn operation the sink needs; the adapter's turn operations provide it. */
type SignalOperations = {
  readonly onSignal?: (
    input: TurnSignalReport & { readonly turnId: string },
  ) => Effect.Effect<void, { readonly code: string }>;
};

/**
 * The sink for one activation, or none when the runtime records no signals.
 * Each report becomes one write that names its turn, so a late report for a
 * finished turn changes nothing. A write that fails logs a warning and leaves
 * the adapter running. A repeat of the last report skips the write; writes run
 * in report order, so the last report is what the stored signal will be.
 */
export const makeTurnSignalSink = (
  turns: SignalOperations,
): Effect.Effect<TurnSignalSink | undefined> => {
  const { onSignal } = turns;
  if (onSignal === undefined) return Effect.succeed(void 0);
  return Effect.map(Effect.context(), (services) => {
    const run = Effect.runForkWith(services);
    const names = new Set<string>();
    let last = "";
    const record = (turnId: string, report: TurnSignalReport) =>
      onSignal({ ...report, turnId }).pipe(
        Effect.catch((error) =>
          Effect.suspend(() => {
            if (last === keyOf(turnId, report)) last = "";
            return Effect.logWarning(
              "maia.node.turn_signal_unrecorded",
              new Map<string, unknown>([["code", error.code]]),
            );
          }),
        ),
      );
    return (turnId, report) => {
      logNameOnce(run, names, report);
      const key = keyOf(turnId, report);
      if (key === last) return;
      last = key;
      run(record(turnId, report));
    };
  });
};

/**
 * The sink an adapter gets: it calls `onCompacted` when a frame ends a
 * compaction, then hands the report to `sink`, when the runtime records
 * signals.
 */
export const noticeCompaction =
  (sink: TurnSignalSink | undefined, onCompacted: () => void): TurnSignalSink =>
  (turnId, report) => {
    if ("compacted" in report) onCompacted();
    sink?.(turnId, report);
  };
