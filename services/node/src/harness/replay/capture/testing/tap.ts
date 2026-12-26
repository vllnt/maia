import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import { makeTestProcessResourceManager } from "../../../../runtime/process/resource/index.js";
import { type Adapter, registrationOf } from "../../testing/adapters.js";
import { makeRegistry } from "../../testing/drive.js";
import { CALM_POLLS, POLL, type WorldParts } from "../../testing/stage.js";
import type { Trace, TraceEvent } from "../../testing/tape/index.js";
import {
  hostHook,
  mergeTape,
  type PlacedLine,
  type WireCodec,
  type WireLine,
} from "../../testing/tape/index.js";
import { recordingManager } from "../../testing/tape/index.js";

/** What a recording's tap collects, and whether anything moved since the last look. */
type Tap = {
  closed: boolean;
  moved: boolean;
  seen: number;
  /** The run's trace, so a wire line knows the count of trace lines before it. */
  trace?: Trace;
  readonly wire: PlacedLine[];
  /** Whether a hook of the host's own settings printed text: see `hostHook`. */
  worded: boolean;
};

const take = (tap: Tap, codec: WireCodec, line: WireLine) => {
  if (tap.closed) return;
  tap.moved = true;
  const hook = hostHook(line);
  if (hook === "worded") tap.worded = true;
  if (hook !== undefined) return;
  tap.wire.push({
    at: tap.trace?.events.length ?? 0,
    text: codec.recorded(line),
  });
};

/** A recording's tap, and the manager that launches the real CLI through it. */
export const tapOf = (
  codec: WireCodec,
  recording: Parameters<typeof recordingManager>[2],
) => {
  const tap: Tap = {
    closed: false,
    moved: false,
    seen: 0,
    wire: [],
    worded: false,
  };
  const manager = recordingManager(
    makeTestProcessResourceManager().manager,
    (line) => {
      take(tap, codec, line);
    },
    recording,
  );
  return { manager, tap };
};

/** Ends once neither the wire nor the trace moved for the calm polls. */
const quiet = (tap: Tap, trace: Trace, calm = 0): Effect.Effect<void> =>
  Effect.sleep(POLL).pipe(
    Effect.andThen(
      Effect.suspend(() => {
        const moved = tap.moved || trace.events.length !== tap.seen;
        tap.moved = false;
        tap.seen = trace.events.length;
        if (!moved && calm + 1 >= CALM_POLLS) return Effect.void;
        return quiet(tap, trace, moved ? 0 : calm + 1);
      }),
    ),
  );

/** The world of a recording: each step waits for quiet, and the tape closes once the run is quiet. */
export const recordingParts = (
  tap: Tap,
  adapter: Omit<Adapter, "rig">,
  input: { readonly release: () => void; readonly version: string },
): WorldParts => ({
  beforeStep: (trace) => quiet(tap, trace),
  header: { cli: input.version },
  registry: (rig) => {
    tap.trace = rig.trace;
    return makeRegistry(rig, registrationOf({ ...adapter, rig }));
  },
  settle: (trace) =>
    Effect.andThen(
      quiet(tap, trace),
      Effect.sync(() => {
        tap.closed = true;
      }),
    ),
  steered: (trace) =>
    Effect.andThen(quiet(tap, trace), Effect.sync(input.release)),
});

/** A run's trace lines with each id the run minted named as its wire names it. */
export const tracedBy = (
  codec: WireCodec,
  events: readonly TraceEvent[],
): readonly TraceEvent[] =>
  events.map((event) =>
    Object.fromEntries(
      Object.entries(event).flatMap(([key, value]) =>
        typeof value === "string" ? [[key, codec.traced(value)]] : [],
      ),
    ),
  );

/** How much of a failed recording its failure shows: the last lines, each cut short. */
const TAPE_END = { characters: 600, lines: 30 };

/**
 * A recording's failure with the end of what it had recorded, redacted as a
 * fixture is, so whoever records sees where the CLI and the adapter stopped.
 */
export const withTapeEnd = (
  error: NodeRuntimeError,
  tap: Tap,
  redact: (text: string) => string,
) => {
  const tape = mergeTape(
    (tap.trace?.events ?? []).map((event) => redact(JSON.stringify(event))),
    tap.wire,
  );
  const end = tape
    .slice(-TAPE_END.lines)
    .map((line) => line.slice(0, TAPE_END.characters));
  return makeNodeRuntimeError(
    error.code,
    `${error.message}\nThe recording ended with:\n${end.join("\n")}`,
  );
};
