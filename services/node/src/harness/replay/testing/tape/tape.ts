import { Schema } from "effect";

import type { ProcessResourceLaunchRequest } from "../../../../runtime/process/resource/index.js";

import type { TraceEvent } from "./trace.js";

/**
 * One thing that crossed a vendor adapter's process boundary. `launch`, `in`,
 * `in-close` and `stop` are what the adapter did to the process; `out`, `err`
 * and `exit` are what the process did. `process` counts the launches of a run
 * from 1. A launch keeps the whole request the adapter made: see `launchLine`.
 */
export type WireLine = typeof wireLineSchema.Type;

/** A wire line as fixture text, and the count of trace lines the run held when it crossed. */
export type PlacedLine = { readonly at: number; readonly text: string };

/** A frame as the fixture keeps it: the parsed JSON of a line, or the line itself. */
export const frameOf = (line: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(line);
    return parsed;
  } catch {
    return line;
  }
};

/** Splits a byte stream into its lines, keeping the tail of a chunk for the next one. */
export const lineReader = (
  take: (line: string) => void,
): ((bytes: Uint8Array) => void) => {
  const decoder = new TextDecoder();
  const state = { pending: "" };
  return (bytes) => {
    const lines =
      `${state.pending}${decoder.decode(bytes, { stream: true })}`.split("\n");
    state.pending = lines.pop() ?? "";
    lines.filter((line) => line !== "").forEach(take);
  };
};

/** A fixture's lines in order: each wire line follows the trace lines that came before it. */
export const mergeTape = (
  trace: readonly string[],
  wire: readonly PlacedLine[],
): readonly string[] =>
  Array.from({ length: trace.length + 1 }, (_, index) => index).flatMap(
    (index) => [
      ...wire.filter(({ at }) => at === index).map(({ text }) => text),
      ...trace.slice(index, index + 1),
    ],
  );

/** A wire line ends with its `wire` key, which no trace line has. */
const WIRE_LINE = /"wire":"[a-z-]+"\}$/u;

/** A fixture's text split back into its trace lines and its placed wire lines, as recorded text. */
export const splitTape = (
  text: string,
): {
  readonly trace: readonly string[];
  readonly wire: readonly PlacedLine[];
} => {
  const lines = text.split("\n").filter((line) => line !== "");
  const trace = lines.filter((line) => !WIRE_LINE.test(line));
  const wire = lines.flatMap((line, index) =>
    WIRE_LINE.test(line)
      ? [
          {
            at: lines.slice(0, index).filter((each) => !WIRE_LINE.test(each))
              .length,
            text: line,
          },
        ]
      : [],
  );
  return { trace, wire };
};

export const isRecord = (
  value: unknown,
): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The trace line a text holds; a fixture's trace lines are flat strings. */
export const traceLine = (text: string): TraceEvent => {
  const parsed: unknown = JSON.parse(text);
  return Object.fromEntries(
    Object.entries(isRecord(parsed) ? parsed : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
};

const wireLineSchema = Schema.Union([
  Schema.Struct({
    launch: Schema.Unknown,
    process: Schema.Number,
    wire: Schema.Literal("launch"),
  }),
  Schema.Struct({
    code: Schema.NullOr(Schema.Number),
    process: Schema.Number,
    signal: Schema.NullOr(Schema.String),
    wire: Schema.Literal("exit"),
  }),
  Schema.Struct({
    frame: Schema.Unknown,
    process: Schema.Number,
    wire: Schema.Literals(["err", "in", "out"]),
  }),
  Schema.Struct({
    process: Schema.Number,
    wire: Schema.Literals(["in-close", "stop"]),
  }),
]);

export const decodeWireLine = Schema.decodeUnknownSync(
  Schema.fromJsonString(wireLineSchema),
);

/** What a launch line needs to know of the Node that launches. */
export type Launcher = {
  /** A credential's value: a variable that holds one keeps its name alone. */
  readonly credentials: readonly string[];
  /** The Node's own variables, which differ between a recording and a replay. */
  readonly inherited: Readonly<Record<string, string | undefined>>;
};

/** Stands for the value of a variable the adapter handed on from the Node unchanged. */
export const INHERITED = "<inherited>";

/** A value with the keys of each record in order, so a line never depends on how the adapter built it. */
const ordered = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(ordered);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, ordered(value[key])]),
  );
};

/**
 * The line of a launch: the whole request the adapter made, so a replay fails
 * an adapter that launches another executable, in another folder, in another
 * filesystem mode, under other limits or another owner, or with another
 * variable. Each variable keeps its value, but for two kinds: a credential
 * keeps its name alone, under `credentials`, and a variable the adapter handed
 * on from the Node unchanged reads `<inherited>`.
 */
export const launchLine = (
  request: ProcessResourceLaunchRequest,
  process: number,
  { credentials, inherited }: Launcher,
): WireLine => {
  const { arguments_, environment, ...rest } = request;
  const variables = Object.entries(environment).flatMap(([name, value]) =>
    value === undefined ? [] : [[name, value] as const],
  );
  return {
    launch: ordered({
      ...rest,
      arguments: arguments_,
      credentials: variables
        .filter(([, value]) => credentials.includes(value))
        .map(([name]) => name)
        .toSorted(),
      environment: Object.fromEntries(
        variables
          .filter(([, value]) => !credentials.includes(value))
          .map(([name, value]) => [
            name,
            inherited[name] === value ? INHERITED : value,
          ]),
      ),
    }),
    process,
    wire: "launch",
  };
};

/** The frames a vendor CLI writes around a hook that the recording host's own settings run. */
const HOST_HOOK_FRAMES = new Set([
  "hook_progress",
  "hook_response",
  "hook_started",
]);

/** Where such a frame carries what the hook printed. */
const HOOK_WORDS = ["output", "stderr", "stdout"];

/**
 * What a line is to a recording when the process wrote it for a hook of the
 * recording host's own settings, which run under every Session on that host:
 * `silent` when the hook printed nothing, `worded` when it did. No adapter
 * reads such a frame, so a recording drops a silent one and a fixture is the
 * same whatever the host's settings; a worded one holds the host's own text.
 */
export const hostHook = (line: WireLine): "silent" | "worded" | undefined => {
  if (line.wire !== "out" || !isRecord(line.frame)) return undefined;
  const { frame } = line;
  if (frame.type !== "system" || !HOST_HOOK_FRAMES.has(String(frame.subtype)))
    return undefined;
  return HOOK_WORDS.every((key) => (frame[key] ?? "") === "")
    ? "silent"
    : "worded";
};
