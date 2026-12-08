import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  EXECUTOR_IDS,
  MAX_TURN_INPUT_BYTES,
  type Routine,
  type RoutineCreatePreviewParameters,
  routineCreatePreviewParametersSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import { cell } from "../../command-line/emit/index.js";

/** The `schema` value of a routine file `routine import` maps. */
export const ROUTINE_FILE_SCHEMA = "vllnt.routine/v1";
/** The `host` that leaves a routine on the Node the command addresses. */
export const ANY_HOST = "any";

/** Why one file cannot import; a message never carries a value from the file. */
export type ImportRefusal = {
  readonly code:
    | "file_invalid"
    | "host_mismatch"
    | "host_unknown"
    | "prompt_link"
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

export type RoutineFile = typeof routineFile.Type;

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);
const decodeFile = Schema.decodeUnknownEffect(routineFile, {
  onExcessProperty: "error",
});

/** Names the kind of each problem and where, never the value: a file may hold a secret. */
const describeIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  checkHook: ({ filter }) =>
    typeof filter.annotations?.expected === "string"
      ? `expected ${filter.annotations.expected}`
      : "invalid value",
  leafHook: ({ _tag }) => _tag,
});

/** Every problem of a decode, each as its place and kind, never a value. */
export const issueListOf = (issue: SchemaIssue.Issue): readonly string[] =>
  describeIssues(issue).issues.map(({ message, path = [] }) => {
    const fields = path.map((segment) =>
      String(typeof segment === "object" ? segment.key : segment),
    );
    const detail =
      fields.join(".") !== "template" && message.startsWith("expected ")
        ? "invalid value"
        : message;
    return cell([...fields, detail].join(" "));
  });

/** The first problems of a decode, each as its place and kind, never a value. */
export const issuesOf = (issue: SchemaIssue.Issue): string =>
  issueListOf(issue).slice(0, 3).join("; ");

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
          `The file is not a ${ROUTINE_FILE_SCHEMA} routine: ${issuesOf(issue)}.`,
        ),
      ),
  );

/** The rules a schema cannot state: the id equals the file name, one kind of schedule, no per-routine tools. */
const checkRoutineFile = (
  file: RoutineFile,
  name: string,
): Effect.Effect<RoutineFile, ImportRefusal> => {
  const { id, schedule: given, tools } = file;
  if (id !== name)
    return invalid(`The routine id must equal the file name ${name}.`);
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
 * rules, an id that equals the file's name, and none of the tools Maia cannot
 * grant per routine. A refusal never prints a value from the file.
 */
export const parseRoutineFile = (
  text: string,
  name: string,
): Effect.Effect<RoutineFile, ImportRefusal> =>
  Effect.flatMap(decodeRoutineFile(text), (file) =>
    checkRoutineFile(file, name),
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
): Effect.Effect<RoutineCreatePreviewParameters["schedule"], ImportRefusal> => {
  const { event, timezone = "Europe/Paris" } = given;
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
            ({ argv, name }) => `- ${cell(name)}: ${cell(argv.join(" "))}`,
          ),
        ].join("\n"),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
};

/** What no Maia routine carries; the plan lists it so nothing vanishes unseen. */
const ignoredOf = (file: RoutineFile, mapsModel: boolean): readonly string[] =>
  (
    [
      [!mapsModel, "engine.model"],
      [true, "engine.effort"],
      [file.engine.timeoutS !== undefined, "engine.timeout_s"],
      [file.gate !== undefined, "gate"],
      [file.output !== undefined, "output"],
      [file.owner !== undefined, "owner"],
      [file.maia !== undefined, "maia"],
    ] as const
  ).flatMap(([present, name]) => (present ? [name] : []));

/** A file as the Node's create input, and what the plan shows about it. */
export type MappedRoutine = {
  readonly collect: number;
  readonly host: string;
  readonly ignored: readonly string[];
  readonly input: RoutineCreatePreviewParameters;
};

/** What a mapping needs beyond the file: the Project, and the Connection that carries the model. */
export type MapOptions = {
  readonly connectionId?: string;
  readonly projectId: string;
};

/** The same command ID for the same mapped routine, so a retry reuses it. */
export const commandIdOf = (draft: object): string =>
  `command_${createHash("sha256").update(JSON.stringify(draft)).digest("hex").slice(0, 32)}`;

const checkSize = (prompt: string): Effect.Effect<void, ImportRefusal> => {
  const size = new TextEncoder().encode(prompt).length;
  return size > MAX_TURN_INPUT_BYTES
    ? refusal(
        "prompt_too_large",
        `The prompt is ${String(size)} bytes; a turn takes at most ${String(MAX_TURN_INPUT_BYTES)}.`,
      )
    : Effect.void;
};

type Pieces = {
  readonly prompt: string;
  readonly scheduled: RoutineCreatePreviewParameters["schedule"];
};

const draftOf = (
  file: RoutineFile,
  { prompt, scheduled }: Pieces,
  { connectionId, projectId }: MapOptions,
) => ({
  name: file.id,
  ...(file.enabled === false ? { paused: true } : {}),
  schedule: scheduled,
  template: {
    ...(connectionId === undefined
      ? {}
      : { connectionId, model: file.engine.model }),
    executor:
      file.engine.cli === "claude"
        ? EXECUTOR_IDS.claudeCode
        : EXECUTOR_IDS.codex,
    projectId,
    prompt,
  },
});

/**
 * Maps a routine file and its prompt body onto a routine create input. The
 * model goes with a Connection, which the Node requires for one. Nothing
 * reads the credentials of the file.
 */
export const mapRoutineFile = (
  file: RoutineFile,
  body: string,
  options: MapOptions,
): Effect.Effect<MappedRoutine, ImportRefusal> =>
  Effect.gen(function* () {
    const prompt = promptOf(file, body);
    yield* checkSize(prompt);
    const scheduled = yield* scheduleOf(file.schedule);
    const draft = draftOf(file, { prompt, scheduled }, options);
    const parsed = routineCreatePreviewParametersSchema.safeParse({
      ...draft,
      commandId: commandIdOf(draft),
    });
    if (!parsed.success)
      return yield* invalid(
        "The routine does not fit a Node routine: check its schedule, timezone, event and prompt.",
      );
    return {
      collect: collectOf(file).length,
      host: file.host,
      ignored: ignoredOf(file, options.connectionId !== undefined),
      input: parsed.data,
    };
  });

/** A routine's definition without its mode default: an absent mode is `new`. */
const definitionOf = ({
  schedule: scheduled,
  template,
}: Pick<Routine, "schedule" | "template">) => ({
  schedule: scheduled,
  template: { ...template, mode: template.mode ?? "new" },
});

/** Whether a live routine already holds what the file asks for: same schedule and template, in any state. */
export const holdsDefinition = (
  live: Routine,
  input: RoutineCreatePreviewParameters,
): boolean => isDeepStrictEqual(definitionOf(live), definitionOf(input));
