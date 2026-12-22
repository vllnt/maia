import { EXECUTOR_IDS, MAX_TURN_INPUT_BYTES } from "@maiaos/sdk";
import { Effect, Schema, SchemaIssue } from "effect";

import type {
  RoutineDraft,
  RoutineScheduleInput,
} from "../operations/index.js";

/** The `schema` value of a routine file this mapping reads. */
export const ROUTINE_FILE_SCHEMA = "vllnt.routine/v1";
/** The `host` that leaves a routine on the Node the panel addresses. */
export const ANY_HOST = "any";
/** The zone of a schedule that names none. */
export const DEFAULT_TIMEZONE = "Europe/Paris";
/** Largest routine or prompt file the panel reads. */
export const MAX_FILE_BYTES = 64 * 1024;

/** Why one file cannot import; a message never carries a value from the file. */
export type ImportRefusal = {
  readonly code:
    | "file_invalid"
    | "host_mismatch"
    | "host_unknown"
    | "prompt_missing"
    | "prompt_too_large"
    | "schedule_unsupported"
    | "tools_unsupported";
  readonly message: string;
};

/** A failed step as the refusal that ends one file's import. */
export const refusal = (
  code: ImportRefusal["code"],
  message: string,
): Effect.Effect<never, ImportRefusal> => Effect.fail({ code, message });

const invalid = (message: string) => refusal("file_invalid", message);

const FORMAT_CHARACTER = /^\p{Cf}$/u;
const JOINERS: ReadonlySet<number> = new Set([8204, 8205]);

const isControl = (character: string): boolean => {
  const point = character.codePointAt(0) ?? 0;
  return (
    point <= 31 ||
    (point >= 127 && point <= 159) ||
    point === 8232 ||
    point === 8233 ||
    (FORMAT_CHARACTER.test(character) && !JOINERS.has(point))
  );
};

/**
 * One line of text a screen shows: a replacement mark stands in for each
 * control character, line breaks and invisible format characters included, so
 * a name a file chose never hides or reorders what is around it.
 */
export const plain = (value: string): string =>
  Array.from(value, (character) =>
    isControl(character) ? "�" : character,
  ).join("");

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

const collectCommand = Schema.Struct({
  argv: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
  name: Schema.String,
  timeoutS: Schema.optional(Schema.Number),
}).pipe(Schema.encodeKeys({ timeoutS: "timeout_s" }));

const engine = Schema.Struct({
  baseUrl: Schema.optional(Schema.String),
  cli: Schema.Literals(["claude", "codex"]),
  effort: Schema.String,
  keyFile: Schema.String,
  model: Schema.String,
  timeoutS: Schema.optional(Schema.Number),
}).pipe(
  Schema.encodeKeys({
    baseUrl: "base_url",
    keyFile: "key_file",
    timeoutS: "timeout_s",
  }),
);

const schedule = Schema.Struct({
  event: Schema.optional(Schema.String),
  everyMinutes: Schema.optional(
    Schema.Int.check(Schema.isBetween({ maximum: 1440, minimum: 5 })),
  ),
  times: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isPattern(TIME))).check(
      Schema.isMinLength(1),
    ),
  ),
  timezone: Schema.optional(Schema.String),
}).pipe(Schema.encodeKeys({ everyMinutes: "every_minutes" }));

/**
 * The routine file. Strict decoding fails on an unknown key. The schema lists
 * `key_file` and `base_url` to let them pass; no code reads either one.
 */
const routineFile = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  engine,
  gate: Schema.optional(Schema.Unknown),
  goal: Schema.String,
  host: Schema.String,
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9-]{2,48}$/u)),
  maia: Schema.optional(Schema.Unknown),
  output: Schema.optional(Schema.Unknown),
  owner: Schema.optional(Schema.Unknown),
  promptFile: Schema.String.check(Schema.isPattern(/^(?!\.\.?$)[^/\\]+$/u)),
  schedule,
  schema: Schema.Literal(ROUTINE_FILE_SCHEMA),
  tools: Schema.optional(
    Schema.Struct({
      agent: Schema.optional(Schema.Array(Schema.Unknown)),
      collect: Schema.optional(Schema.Array(collectCommand)),
      mcp: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
}).pipe(Schema.encodeKeys({ promptFile: "prompt_file" }));

/** A decoded routine file. */
export type RoutineFile = typeof routineFile.Type;

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);
const decodeFile = Schema.decodeUnknownEffect(routineFile, {
  onExcessProperty: "error",
});

/** Names the kind of each problem and where, never the value: a file may hold a secret. */
const describeIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  checkHook: () => "invalid value",
  leafHook: ({ _tag }) => _tag,
});

const where = ({ issues }: ReturnType<typeof describeIssues>): string =>
  issues
    .slice(0, 3)
    .map(({ message, path = [] }) =>
      [
        ...path.map((segment) =>
          String(typeof segment === "object" ? segment.key : segment),
        ),
        message,
      ].join(" "),
    )
    .map(plain)
    .join("; ");

const decodeRoutineFile = (
  text: string,
): Effect.Effect<RoutineFile, ImportRefusal> =>
  Effect.flatMap(
    Effect.catch(decodeJson(text), () =>
      invalid("The file is not valid JSON."),
    ),
    (document) =>
      Effect.catch(decodeFile(document), ({ issue }) =>
        invalid(
          `The file is not a ${ROUTINE_FILE_SCHEMA} routine: ${where(describeIssues(issue))}.`,
        ),
      ),
  );

const EXTENSION = ".json";

/** The rules a schema cannot state: the id equals the file name, one kind of schedule, no per-routine tools. */
const checkRoutineFile = (
  file: RoutineFile,
  name: string,
): Effect.Effect<RoutineFile, ImportRefusal> => {
  const { id, schedule: given, tools } = file;
  if (id !== name)
    return invalid(`The routine id must equal the file name ${plain(name)}.`);
  const kinds = [given.event, given.everyMinutes, given.times];
  if (kinds.filter((value) => value !== undefined).length !== 1)
    return invalid(
      "The schedule must give exactly one of times, every_minutes or event.",
    );
  return (tools?.agent?.length ?? 0) + (tools?.mcp?.length ?? 0) > 0
    ? refusal(
        "tools_unsupported",
        "Maia grants no per-routine agent or mcp tools; the executor and Agent policy govern them.",
      )
    : Effect.succeed(file);
};

/**
 * A routine file's decoded content: the JSON, the format's own fields and
 * rules, an id that equals the file's name without `.json`, and none of the
 * tools Maia cannot grant per routine. A refusal never prints a value from
 * the file.
 *
 * PENDING: one shared mapping for the CLI and the panel. This is a browser
 * port of the CLI's routine import (`apps/cli/src/routine/portable.ts`); until
 * the shared mapping lands, a change to the format changes both.
 */
export const parseRoutineFile = (
  text: string,
  fileName: string,
): Effect.Effect<RoutineFile, ImportRefusal> =>
  Effect.flatMap(decodeRoutineFile(text), (file) =>
    checkRoutineFile(
      file,
      fileName.endsWith(EXTENSION)
        ? fileName.slice(0, -EXTENSION.length)
        : fileName,
    ),
  );

const distinct = (values: readonly number[]): readonly number[] =>
  [...new Set(values)].sort((left, right) => left - right);

/** One cron expression for times that share a minute or share an hour. */
const cronOfTimes = (times: readonly string[]): string | undefined => {
  const hours = distinct(times.map((time) => Number(time.slice(0, 2))));
  const minutes = distinct(times.map((time) => Number(time.slice(3))));
  return minutes.length === 1 || hours.length === 1
    ? `${minutes.join(",")} ${hours.join(",")} * * *`
    : undefined;
};

/** Every N minutes when N divides an hour, else every whole number of hours that divides a day. */
const cronOfInterval = (minutes: number): string | undefined => {
  if (minutes < 60)
    return 60 % minutes === 0 ? `*/${String(minutes)} * * * *` : undefined;
  if (minutes % 60 !== 0 || 1440 % minutes !== 0) return undefined;
  const hours = minutes / 60;
  return hours === 24 ? "0 0 * * *" : `0 */${String(hours)} * * *`;
};

const cronOf = ({
  everyMinutes,
  times,
}: RoutineFile["schedule"]): string | undefined => {
  if (times !== undefined) return cronOfTimes(times);
  return everyMinutes === undefined ? undefined : cronOfInterval(everyMinutes);
};

const scheduleOf = (
  given: RoutineFile["schedule"],
): Effect.Effect<RoutineScheduleInput, ImportRefusal> => {
  const { event, timezone = DEFAULT_TIMEZONE } = given;
  if (event !== undefined) return Effect.succeed({ event });
  const expression = cronOf(given);
  return expression === undefined
    ? refusal(
        "schedule_unsupported",
        "The schedule is not one cron expression: times must share a minute or an hour, and every_minutes must divide 60 or be whole hours dividing 24.",
      )
    : Effect.succeed({ expression, timezone });
};

const collectOf = ({ tools }: RoutineFile) => tools?.collect ?? [];

/** The goal, the prompt file, then the collect commands as steps the agent runs. */
const promptOf = (file: RoutineFile, body: string): string => {
  const commands = collectOf(file);
  return [
    file.goal,
    body.trimEnd(),
    commands.length === 0
      ? ""
      : [
          "Before you answer, run these read-only commands and use their output:",
          ...commands.map(
            ({ argv, name }) => `- ${plain(name)}: ${plain(argv.join(" "))}`,
          ),
        ].join("\n"),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
};

/** What no Maia routine carries; the plan lists it so nothing vanishes unseen. The panel maps no model: it needs a Connection. */
const ignoredOf = (file: RoutineFile): readonly string[] =>
  (
    [
      [true, "engine.model"],
      [true, "engine.effort"],
      [file.engine.timeoutS !== undefined, "engine.timeout_s"],
      [file.gate !== undefined, "gate"],
      [file.output !== undefined, "output"],
      [file.owner !== undefined, "owner"],
      [file.maia !== undefined, "maia"],
    ] as const
  ).flatMap(([present, name]) => (present ? [name] : []));

/** A file as the Node's create draft, and what the plan shows about it. */
export type MappedRoutine = {
  /** The count of collect commands the prompt carries as steps. */
  readonly collect: number;
  readonly draft: RoutineDraft;
  /** The `host` the file names: `any`, or the Node it runs on. */
  readonly host: string;
  readonly ignored: readonly string[];
};

/** What a mapping needs beyond the file: the Project the routine belongs to. */
export type MapOptions = { readonly projectId: string };

const checkSize = (prompt: string): Effect.Effect<void, ImportRefusal> => {
  const size = new TextEncoder().encode(prompt).length;
  return size > MAX_TURN_INPUT_BYTES
    ? refusal(
        "prompt_too_large",
        `The prompt is ${String(size)} bytes; a turn takes at most ${String(MAX_TURN_INPUT_BYTES)}.`,
      )
    : Effect.void;
};

/**
 * Maps a routine file and its prompt body onto a routine create draft: the
 * schedule as cron or an event, `enabled: false` as paused, `engine.cli` as
 * its executor. The model and the connection are not mapped and the plan lists
 * the model as ignored. Nothing reads the credentials of the file.
 *
 * PENDING: one shared mapping for the CLI and the panel (see
 * `parseRoutineFile`).
 */
export const mapRoutineFile = (
  file: RoutineFile,
  body: string,
  { projectId }: MapOptions,
): Effect.Effect<MappedRoutine, ImportRefusal> =>
  Effect.gen(function* () {
    const prompt = promptOf(file, body);
    yield* checkSize(prompt);
    const scheduled = yield* scheduleOf(file.schedule);
    return {
      collect: collectOf(file).length,
      draft: {
        name: file.id,
        ...(file.enabled === false ? { paused: true } : {}),
        schedule: scheduled,
        template: {
          executor:
            file.engine.cli === "claude"
              ? EXECUTOR_IDS.claudeCode
              : EXECUTOR_IDS.codex,
          projectId,
          prompt,
        },
      },
      host: file.host,
      ignored: ignoredOf(file),
    };
  });
