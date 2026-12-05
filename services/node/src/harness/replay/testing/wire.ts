import { Schema } from "effect";

import {
  holdsVendorCatalog,
  VENDOR_CATALOG_KEYS,
} from "../../../../scripts/harness-fixture-scan.mjs";
import type { ProcessResourceLaunchRequest } from "../../../runtime/process/resource/index.js";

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

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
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

const decodeWireLine = Schema.decodeUnknownSync(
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

/** One live value a fixture names by a placeholder: a folder of the run or a scenario prompt. */
export type Place = { readonly live: string; readonly placeholder: string };

/**
 * A kind of value a run mints anew each time. A recording names each value by
 * the order it first appears, and a replay binds the name to the value its own
 * run minted, so no run's own ids reach a fixture.
 */
type TokenKind = {
  /** Finds each live value in a line's text. */
  readonly find: RegExp;
  /** A live value for a token the process minted, which no adapter frame bound. */
  readonly mint: (index: number) => string;
  readonly name: string;
  readonly placeholder: (index: number) => string;
  /** What a live value looks like, for a token the replay has yet to bind. */
  readonly shape: string;
};

const TOKEN_KINDS: readonly TokenKind[] = [
  {
    find: /(?<="request_id":)"[^"<]*"/gu,
    mint: (index) => `"replay-request-${String(index)}"`,
    name: "request",
    placeholder: (index) => `"<request-${String(index)}>"`,
    shape: String.raw`"[^"]*"`,
  },
  {
    find: /(?<="id":)\d+/gu,
    mint: (index) => String(900_000 + index),
    name: "id",
    placeholder: (index) => `"<id-${String(index)}>"`,
    shape: String.raw`\d+`,
  },
  {
    find: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gu,
    mint: (index) =>
      `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    name: "uuid",
    placeholder: (index) => `<uuid-${String(index)}>`,
    shape: "[0-9a-f-]{36}",
  },
];

/** A token as a fixture writes it. */
const TOKEN = /"<(?:request|id)-\d+>"|<uuid-\d+>/gu;

const kindOf = (token: string) =>
  TOKEN_KINDS.find(({ name }) => token.includes(`<${name}-`));

const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/gu;

/** The time every recorded frame carries; a replay reads no clock. */
const RECORDED_TIME = "2026-01-01T00:00:00.000Z";

/**
 * A measured duration, a moment a clock gave or a process id: a number that
 * differs between two runs of one scenario.
 */
const MEASURED = /(?:_ms|Ms|[a-z]Milliseconds|[a-z]At)$|^(?:pid|timestamp)$/u;

/** A process id that a CLI writes as text. */
const PROCESS_ID = /^processId$/u;
const DIGITS = /^\d+$/u;

/** A socket a process names after its own process id. */
const PROCESS_SOCKET = /\/\d+\.sock\b/gu;

/** The day and time a CLI names a file of its own after, and the folders of that day around it. */
const FILE_TIME = /\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}/gu;
const DAY_FOLDERS = /\/\d{4}\/\d{2}\/\d{2}\//gu;

/** A text with the recorded time for each reading of a clock, and one name for each process socket. */
const unclocked = (text: string) =>
  text
    .replaceAll(TIMESTAMP, RECORDED_TIME)
    .replaceAll(FILE_TIME, "2026-01-01T00-00-00")
    .replaceAll(DAY_FOLDERS, "/2026/01/01/")
    .replaceAll(PROCESS_SOCKET, "/0.sock");

/**
 * A cost per model that the vendor derives from its own price list, which no
 * adapter reads. A result's `total_cost_usd` stays: the adapter reports it as
 * the turn's cost.
 */
const PRICED = /^costUSD$/u;

/** One value of a line: zero for a measured or priced number, and for a process id written as text. */
const settledValue = (key: string, each: unknown): unknown => {
  if (typeof each === "number" && (MEASURED.test(key) || PRICED.test(key)))
    return 0;
  return typeof each === "string" && PROCESS_ID.test(key) && DIGITS.test(each)
    ? "0"
    : settled(each);
};

/** A line with its measured and priced numbers zeroed. */
const settled = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(settled);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [key, settledValue(key, each)]),
  );
};

/**
 * The vendor's catalog, in the two frames that carry it: its commands, agents,
 * Skills, plugins, tools, models, styles and feature flags, worded by the
 * vendor. No adapter reads any of them, so a recording keeps each key and
 * drops its text.
 */
const CATALOG_KEYS = new Set(VENDOR_CATALOG_KEYS);

const emptied = (value: unknown): unknown => {
  if (Array.isArray(value)) return [];
  return typeof value === "string" ? "" : value;
};

/** A process frame with the vendor's catalog emptied, wherever the frame nests it. */
const uncatalogued = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(uncatalogued);
  if (!isRecord(value)) return value;
  const catalog = holdsVendorCatalog(value);
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key,
      catalog && CATALOG_KEYS.has(key) ? emptied(each) : uncatalogued(each),
    ]),
  );
};

/**
 * A line as a fixture keeps it, before placeholders. A line the process wrote
 * loses its measured numbers and the catalog; a line the adapter wrote stays
 * whole, so a replay compares each number the adapter sends unchanged.
 */
const kept = (line: WireLine): unknown =>
  line.wire === "out" ? uncatalogued(settled(line)) : line;

const escaped = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

const replaceEach = (
  text: string,
  pairs: readonly (readonly [string, string])[],
) =>
  pairs.reduce(
    (result, [from, to]) =>
      from === "" ? result : result.replaceAll(from, to),
    text,
  );

/** Names each minted value of a recorded line by its first appearance, in `names`. */
const nameTokens = (names: Map<string, string>, text: string) =>
  TOKEN_KINDS.reduce(
    (result, kind) =>
      result.replaceAll(kind.find, (value) => {
        const key = `${kind.name}:${value}`;
        const known = names.get(key);
        if (known !== undefined) return known;
        const earlier = [...names.keys()].filter((each) =>
          each.startsWith(`${kind.name}:`),
        );
        const placeholder = kind.placeholder(earlier.length + 1);
        names.set(key, placeholder);
        return placeholder;
      }),
    text,
  );

/** The pattern of one token: its bound value, an earlier group, or a new group in `groups`. */
const tokenPattern = (
  bound: ReadonlyMap<string, string>,
  groups: string[],
  token: string | undefined,
) => {
  if (token === undefined) return "";
  const live = bound.get(token);
  if (live !== undefined) return escaped(live);
  const seen = groups.indexOf(token);
  if (seen !== -1) return `\\${String(seen + 1)}`;
  groups.push(token);
  return `(${kindOf(token)?.shape ?? ""})`;
};

/** The pattern a recorded text matches, with a group for each token the replay has yet to bind. */
const patternOf = (bound: ReadonlyMap<string, string>, recorded: string) => {
  const groups: string[] = [];
  const tokens = recorded.match(TOKEN) ?? [];
  const body = recorded
    .split(TOKEN)
    .map(
      (literal, index) =>
        `${escaped(literal)}${tokenPattern(bound, groups, tokens[index])}`,
    )
    .join("");
  return { groups, pattern: new RegExp(`^${body}$`, "u") };
};

/** Whether an observed text matches a recorded one; a match binds the tokens it meets first. */
const unify = (
  bound: Map<string, string>,
  recorded: string,
  observed: string,
) => {
  const { groups, pattern } = patternOf(bound, recorded);
  const match = pattern.exec(observed);
  if (match === null) return false;
  groups.forEach((token, index) => {
    bound.set(token, match[index + 1] ?? "");
  });
  return true;
};

/** A recorded text with each token as its bound value, or a minted one that `bound` then keeps. */
const liveText = (bound: Map<string, string>, text: string) =>
  text.replaceAll(TOKEN, (token) => {
    const known = bound.get(token);
    if (known !== undefined) return known;
    const minted = kindOf(token)?.mint(bound.size + 1) ?? token;
    bound.set(token, minted);
    return minted;
  });

/**
 * Turns wire lines into fixture text and back. `places` are the run's folders
 * and prompts; `redact` is the kit's own redaction, applied last.
 */
export type WireCodec = {
  /** The fixture text of a line a replay's adapter produced, with its minted values left in place. */
  readonly observed: (line: WireLine) => string;
  /** The live line a recorded text stands for, with every token bound or minted. */
  readonly played: (text: string) => WireLine;
  /** The fixture text of a recorded line, each minted value named by its first appearance. */
  readonly recorded: (line: WireLine) => string;
  /**
   * The text a launch line takes when a refresh of the launches accepts what
   * the adapter launched: the recorded text when it matches, else the observed
   * one with each id as its token. A new id the adapter minted takes the
   * recorded line's next unbound token, in order; undefined when the two lines
   * hold different numbers of such ids, which needs a new recording.
   */
  readonly relaunched: (
    recordedText: string,
    observedText: string,
  ) => string | undefined;
  /** Whether an adapter's line matches the recorded one, binding the tokens it mints. */
  readonly same: (recordedText: string, observedText: string) => boolean;
  /**
   * A trace value with each id the run minted as the token the wire names it
   * by: an adapter may key an item by an id its CLI minted.
   */
  readonly traced: (value: string) => string;
};

const UUID_TOKEN = "<uuid-";

/** Each id a replay bound, from its live value to the token that names it. */
const boundIds = (bound: ReadonlyMap<string, string>) =>
  [...bound]
    .filter(([token]) => token.startsWith(UUID_TOKEN))
    .map(([token, live]) => [live, token] as const);

const UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gu;

/** See `WireCodec.relaunched`. */
const relaunch = (
  bound: Map<string, string>,
  recorded: string,
  observed: string,
) => {
  if (unify(bound, recorded, observed)) return recorded;
  const named = replaceEach(observed, boundIds(bound));
  const fresh = [...new Set(named.match(UUID) ?? [])];
  const open = [
    ...new Set(
      (recorded.match(TOKEN) ?? []).filter((token) => !bound.has(token)),
    ),
  ];
  if (
    open.length !== fresh.length ||
    open.some((token) => !token.startsWith(UUID_TOKEN))
  )
    return;
  open.forEach((token, index) => {
    bound.set(token, fresh[index] ?? "");
  });
  return replaceEach(named, boundIds(bound));
};

export const makeWireCodec = (
  places: readonly Place[],
  redact: (text: string) => string,
): WireCodec => {
  /* Longest live value first, so a folder never rewrites the start of a folder under it. */
  const toPlaceholder = places
    .toSorted((left, right) => right.live.length - left.live.length)
    .map(({ live, placeholder }) => [live, placeholder] as const);
  const toLive = places.map(
    ({ live, placeholder }) => [placeholder, live] as const,
  );
  const names = new Map<string, string>();
  const bound = new Map<string, string>();
  const observed = (line: WireLine) =>
    redact(unclocked(replaceEach(JSON.stringify(kept(line)), toPlaceholder)));
  return {
    observed,
    played: (text) =>
      decodeWireLine(replaceEach(liveText(bound, text), toLive)),
    recorded: (line) => nameTokens(names, observed(line)),
    relaunched: (recordedText, observedText) =>
      relaunch(bound, recordedText, observedText),
    same: (recordedText, observedText) =>
      unify(bound, recordedText, observedText),
    /* A replay holds each token's live value, a recording the name of each value it met. */
    traced: (value) => nameTokens(names, replaceEach(value, boundIds(bound))),
  };
};
