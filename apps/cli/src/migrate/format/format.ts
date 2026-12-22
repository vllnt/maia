import {
  connectionModelIdSchema,
  EXECUTOR_IDS,
  goalSetParametersSchema,
  protocolIdentifierSchema,
  routineScheduleSchema,
  secretNameSchema,
  SESSION_EFFORT_LEVELS,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { CliArgumentError } from "../../command-line/input/index.js";
import { issuesOf } from "../../routine/portable/index.js";

/** The `schema` value of a file `maia migrate` reads. */
export const MIGRATION_SCHEMA = "maia.migration/v1";
/** Largest migration file the CLI reads. */
export const MAX_MIGRATION_BYTES = 1024 * 1024;
/** Most items one class of a migration file lists; a larger set-up splits into files. */
export const MAX_MIGRATION_ITEMS = 64;

const text = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum));

const list = <TItem extends Schema.Top>(item: TItem) =>
  Schema.optionalKey(
    Schema.Array(item).check(Schema.isMaxLength(MAX_MIGRATION_ITEMS)),
  );

/** What names an item in the system it comes from; the same on every export, so a second run meets the same item. */
const sourceId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u),
);
const name = text(160);
const instant = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u,
  ),
  Schema.makeFilter((value: string) => !Number.isNaN(Date.parse(value))),
);

/**
 * A check a parser of the protocol makes. The protocol owns that grammar and
 * publishes its parser alone, so the JSON Schema leaves the rule out.
 */
const taken = <TValue>(parser: {
  readonly safeParse: (value: unknown) => { readonly success: boolean };
}) => Schema.makeFilter((value: TValue) => parser.safeParse(value).success);

/**
 * A secret's name and never its value. The protocol's secret-name parser
 * decides what a name is, as `maia secret` does. The pattern is the format's
 * own guess at a value: a run of more than 16 letters and digits, or more than
 * 8 digits in all, has the shape of a key, a token or a hash.
 */
const secretName = Schema.String.check(
  Schema.isPattern(/^(?![\s\S]*[A-Za-z0-9]{17})(?!(?:\D*\d){9})/u),
  taken(secretNameSchema),
);
const credential = Schema.Struct({ secret: secretName }).pipe(
  Schema.annotate({
    description:
      "A credential by the name of a secret, never its value: the importing person stores the value with `maia secret`.",
  }),
);

/** A user before a host: at most 32 characters and no run of 17 letters and digits, which refuses a long token where a user belongs. */
const USER = String.raw`(?![A-Za-z0-9._-]*[A-Za-z0-9]{17})[A-Za-z_][A-Za-z0-9._-]{0,31}@`;
/** A host name or an IPv4 address, with an optional port. */
const HOST = String.raw`[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::\d{1,5})?`;
/** The characters of a repository's path: no query, fragment, escape or colon. */
const SEGMENTS = "[A-Za-z0-9._~/-]";

/**
 * A repository address in one of the forms the format names, and nothing
 * else: `https://host/path` and `http://host/path` with no user,
 * `ssh://user@host/path`, `git://host/path`, and `user@host:path`. No form
 * has room for a password, a query or a fragment.
 */
const remote = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(
    new RegExp(
      `^(?:(?:https?|git)://${HOST}(?:/${SEGMENTS}*)?|ssh://(?:${USER})?${HOST}(?:/${SEGMENTS}*)?|${USER}${HOST}:${SEGMENTS}+)$`,
      "u",
    ),
  ),
);
/** A host name or an IPv4 address, with an optional user and port, and no password. */
const address = Schema.String.check(
  Schema.isMaxLength(255),
  Schema.isPattern(new RegExp(`^(?:${USER})?${HOST}$`, "u")),
);

/** No `..` segment anywhere: a path never climbs out of where it starts. */
const NO_CLIMB = String.raw`(?![\s\S]*(?:^|/)\.\.(?:/|$))`;
const path = (start: string) =>
  Schema.String.check(
    Schema.isMaxLength(4096),
    Schema.isPattern(new RegExp(`^${NO_CLIMB}${start}`, "u")),
  );
/** A folder on the Node's machine, from its root. */
const absolutePath = path("/");
/** A path below the place its field names: the folder of the migration file, or a repository's root. */
const relativePath = path("[^/]");

const project = Schema.Struct({
  credential: Schema.optionalKey(credential),
  defaultBranch: Schema.optionalKey(text(255)),
  name,
  path: Schema.optionalKey(absolutePath),
  remote: Schema.optionalKey(remote),
  sourceId,
}).pipe(
  Schema.annotate({
    description:
      "A project and its repository: a folder on the Node's machine (`path`, absolute), a remote, or both.",
  }),
);

const memory = Schema.Struct({
  createdAt: Schema.optionalKey(instant),
  sourceId,
  text: text(16_384),
});

/**
 * A Session by an exact reference: the `sourceId` of a session of this file,
 * or the `id` of a Session the Node already holds. The format never guesses
 * which one a bare string means.
 */
const sessionReference = Schema.Union([
  Schema.Struct({ sourceId }),
  Schema.Struct({
    id: Schema.String.check(taken(protocolIdentifierSchema)),
  }),
]).pipe(
  Schema.annotate({
    description:
      "A Session: the `sourceId` of a session of this file, or the `id` of a Session the Node holds.",
  }),
);

/** A goal's text, as `maia goal set` takes it: the protocol's goal parser decides. */
const goal = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter(
    (value: string) =>
      goalSetParametersSchema.safeParse({
        commandId: "command_goal",
        sessionId: "session_goal",
        text: value,
      }).success,
  ),
);

/**
 * An effort level a vendor executor documents, the levels `maia session set`
 * takes. Whether the agent's executor takes the level is the Agent
 * definition's check at apply.
 */
const effort = Schema.Literals(SESSION_EFFORT_LEVELS[EXECUTOR_IDS.codex]);

/**
 * A model id as a Connection lists it. The plan checks it against the model
 * catalogue of the executor's system-default Connection, which serves it.
 */
const model = Schema.String.check(
  Schema.isMinLength(1),
  taken(connectionModelIdSchema),
);

const agent = Schema.Struct({
  effort: Schema.optionalKey(effort),
  executor: Schema.optionalKey(text(64)),
  goal: Schema.optionalKey(goal),
  instructions: text(16_384),
  memory: list(memory),
  model: Schema.optionalKey(model),
  name,
  project: Schema.optionalKey(sourceId),
  session: Schema.optionalKey(sessionReference),
  sourceId,
}).pipe(
  Schema.annotate({
    description:
      "An agent or persona: its instructions, the project it works in, the executor that runs it at an optional effort and model, its home Session and the goal set on it, and what it remembers.",
  }),
);

/**
 * A routine's schedule, with the Node's own field names. The union gives the
 * JSON Schema the four shapes; the protocol's schedule parser decides what
 * each field takes, so a schedule the file states is one the Node reads.
 */
const schedule = Schema.Union([
  Schema.Struct({ expression: Schema.String, timezone: Schema.String }),
  Schema.Struct({ everyMinutes: Schema.Int, startsAt: Schema.String }),
  Schema.Struct({ at: Schema.String }),
  Schema.Struct({ event: Schema.String }),
])
  .check(taken(routineScheduleSchema))
  .pipe(
    Schema.annotate({
      description:
        "A schedule as a Maia routine takes one: a cron `expression` in a `timezone`, `everyMinutes` from `startsAt`, one time `at`, or an `event` kind. An instant is UTC with milliseconds.",
    }),
  );

const routine = Schema.Struct({
  agent: Schema.optionalKey(sourceId),
  enabled: Schema.optionalKey(Schema.Boolean),
  executor: Schema.optionalKey(text(64)),
  name,
  project: sourceId,
  prompt: text(65_536),
  schedule,
  session: Schema.optionalKey(sessionReference),
  sourceId,
}).pipe(
  Schema.annotate({
    description:
      "A scheduled prompt in a project, run by an agent of this file or by an executor, or sent into the exact Session `session` names.",
  }),
);

const skill = Schema.Struct({
  contentHash: Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u)),
  credential: Schema.optionalKey(credential),
  name,
  source: Schema.Union([
    Schema.Struct({ folder: relativePath }),
    Schema.Struct({
      path: Schema.optionalKey(relativePath),
      repository: remote,
      revision: Schema.optionalKey(text(255)),
    }),
  ]),
  sourceId,
}).pipe(
  Schema.annotate({
    description:
      "A skill by reference, and the hash of its content: a `folder` relative to the folder of the migration file, or a `repository` with a `path` relative to its root.",
  }),
);

const session = Schema.Struct({
  endedAt: Schema.optionalKey(instant),
  project: Schema.optionalKey(sourceId),
  sourceId,
  startedAt: Schema.optionalKey(instant),
  title: Schema.optionalKey(text(256)),
  transcript: Schema.Union([
    Schema.Struct({ executor: text(64), nativeId: text(128) }),
    Schema.Struct({ location: relativePath }),
  ]),
}).pipe(
  Schema.annotate({
    description:
      "A pointer to one session's history, never the transcript: an executor's native session, or a transcript file at a `location` relative to the folder of the migration file.",
  }),
);

const host = Schema.Struct({
  name,
  reach: Schema.Struct({
    address,
    credential: Schema.optionalKey(credential),
    transport: text(32),
  }),
  role: Schema.optionalKey(text(64)),
  sourceId,
}).pipe(
  Schema.annotate({
    description: "A machine of the set-up and how another machine reaches it.",
  }),
);

/**
 * The migration file: a neutral description of a set-up. Decoding is strict,
 * so an unknown class or field fails; every list is optional.
 */
export const migrationFile = Schema.Struct({
  agents: list(agent),
  hosts: list(host),
  origin: sourceId.pipe(
    Schema.annotate({
      description:
        "The name of the set-up the file describes, the same on every export: a `sourceId` names an item within its origin and its list.",
    }),
  ),
  projects: list(project),
  routines: list(routine),
  schema: Schema.Literal(MIGRATION_SCHEMA),
  sessions: list(session),
  skills: list(skill),
}).pipe(
  Schema.annotate({
    description:
      "A set-up to import with `maia migrate`: the file names its `origin`, and every item carries a `sourceId` that stays the same on every export.",
    title: MIGRATION_SCHEMA,
  }),
);

export type MigrationFile = typeof migrationFile.Type;
type Agent = NonNullable<MigrationFile["agents"]>[number];
type Session = NonNullable<MigrationFile["sessions"]>[number];
type Routine = NonNullable<MigrationFile["routines"]>[number];

/** The JSON Schema (draft 2020-12) of the migration file, generated from `migrationFile`. */
export const migrationJsonSchema = (): Readonly<Record<string, unknown>> => ({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  ...Schema.toJsonSchemaDocument(migrationFile, { onExcessProperty: "error" })
    .schema,
});

const invalid = (message: string) => new CliArgumentError(message);

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);
const decodeFile = Schema.decodeUnknownEffect(migrationFile, {
  onExcessProperty: "error",
});

type Identified = { readonly sourceId: string };

/** Each item whose source id an earlier item of its list already has. */
const repeats = (
  where: string,
  items: readonly Identified[] = [],
): readonly string[] =>
  items.flatMap(({ sourceId: id }, index) =>
    items.findIndex((item) => item.sourceId === id) === index
      ? []
      : [`${where} ${String(index)} sourceId repeats an earlier item`],
  );

/** Each reference of a list's field that names no item of its target list. */
const dangling = (
  [where, field]: readonly [list: string, field: string],
  references: readonly (string | undefined)[],
  known: readonly Identified[],
): readonly string[] =>
  references.flatMap((reference, index) =>
    reference === undefined ||
    known.some(({ sourceId: id }) => id === reference)
      ? []
      : [`${where} ${String(index)} ${field} names no item of this file`],
  );

/** Distinct source ids in every list and in each agent's memory. */
const repeated = ({
  agents = [],
  hosts,
  projects,
  routines,
  sessions,
  skills,
}: MigrationFile): readonly string[] => [
  ...Object.entries({
    agents,
    hosts,
    projects,
    routines,
    sessions,
    skills,
  }).flatMap(([where, items]) => repeats(where, items)),
  ...agents.flatMap(({ memory: entries }, index) =>
    repeats(`agents ${String(index)} memory`, entries),
  ),
];

const projectOf = ({ project: reference }: { readonly project?: string }) =>
  reference;

/** The `sourceId` of the file's session an item names; an existing Session's id names none. */
const sessionOf = ({ session: reference }: Pick<Agent, "session">) =>
  reference !== undefined && "sourceId" in reference
    ? reference.sourceId
    : undefined;

/** Whether a session of this file that an item names works in another project. */
const elsewhere = (
  item: Pick<Agent, "project" | "session">,
  sessions: readonly Session[],
): boolean => {
  const target = sessions.find(({ sourceId: id }) => id === sessionOf(item));
  return target !== undefined && target.project !== item.project;
};

/** References that resolve to an item of the file. */
const unresolved = ({
  agents = [],
  projects = [],
  routines = [],
  sessions = [],
}: MigrationFile): readonly string[] => [
  ...dangling(["agents", "project"], agents.map(projectOf), projects),
  ...dangling(["routines", "project"], routines.map(projectOf), projects),
  ...dangling(["sessions", "project"], sessions.map(projectOf), projects),
  ...dangling(
    ["routines", "agent"],
    routines.map(({ agent: reference }) => reference),
    agents,
  ),
  ...dangling(["agents", "session"], agents.map(sessionOf), sessions),
  ...dangling(["routines", "session"], routines.map(sessionOf), sessions),
];

/**
 * A goal is a Session's, so an agent's goal goes on its home Session; a home
 * Session of this file works in the agent's own project.
 */
const homeProblems = (
  { goal: aim, project: home, session: reference }: Agent,
  index: number,
  sessions: readonly Session[],
): readonly string[] => {
  const where = `agents ${String(index)}`;
  if (reference === undefined)
    return aim === undefined
      ? []
      : [
          `${where} goal needs session: name the agent's home Session, a session sourceId of this file or an existing Session id, that holds the goal`,
        ];
  return elsewhere({ project: home, session: reference }, sessions)
    ? [`${where} session works in another project`]
    : [];
};

/**
 * A routine runs through one route: its agent, its executor, or the Session
 * it targets with or without its agent. An agent and a Session of this file
 * work in the routine's own project.
 */
const routineProblems = (
  item: Routine,
  index: number,
  {
    agents,
    sessions,
  }: {
    readonly agents: readonly Agent[];
    readonly sessions: readonly Session[];
  },
): readonly string[] => {
  const where = `routines ${String(index)}`;
  if (item.executor !== undefined && item.agent !== undefined)
    return [`${where} gives agent and executor: give one`];
  if (item.executor !== undefined && item.session !== undefined)
    return [`${where} gives session and executor: give one`];
  if (elsewhere(item, sessions))
    return [`${where} session works in another project`];
  const home = agents.find(({ sourceId: id }) => id === item.agent)?.project;
  return home === undefined || home === item.project
    ? []
    : [`${where} agent works in another project`];
};

/** One place per project and one runner per routine; an agent runs the routines of its own project. */
const incomplete = ({
  agents = [],
  projects = [],
  routines = [],
  sessions = [],
}: MigrationFile): readonly string[] => [
  ...agents.flatMap((item, index) => homeProblems(item, index, sessions)),
  ...projects.flatMap(({ path: folder, remote: from }, index) =>
    folder === undefined && from === undefined
      ? [`projects ${String(index)} needs path or remote`]
      : [],
  ),
  ...routines.flatMap((item, index) =>
    routineProblems(item, index, { agents, sessions }),
  ),
];

/** Longest problem a refusal prints: a field's name comes from the file, and a refusal stays one short line. */
const MAX_PROBLEM_CHARACTERS = 300;

const refused = (problem: string): CliArgumentError =>
  new CliArgumentError(
    `The file is not a ${MIGRATION_SCHEMA} document: ${problem.slice(0, MAX_PROBLEM_CHARACTERS)}.`,
  );

/** A document tagged with a version this CLI does not read; the refusal names the one it reads, never the file's. */
const OTHER_VERSION = invalid(
  `The file is of another version of the format: this CLI reads ${MIGRATION_SCHEMA}.`,
);

/** The lists of a migration file, each of at most `MAX_MIGRATION_ITEMS` items. */
const LISTS = [
  "agents",
  "hosts",
  "projects",
  "routines",
  "sessions",
  "skills",
] as const;

/** The length of an array longer than the format takes. */
const overLimit = (value: unknown): number | undefined =>
  Array.isArray(value) && value.length > MAX_MIGRATION_ITEMS
    ? value.length
    : undefined;

/** Where a list is too long, and its length: a class, or the memory of an agent. */
const longLists = (document: unknown): readonly [string, number][] =>
  LISTS.flatMap((where) => {
    const items: unknown = Predicate.hasProperty(document, where)
      ? document[where]
      : undefined;
    const length = overLimit(items);
    const own: readonly [string, number][] =
      length === undefined ? [] : [[where, length]];
    if (where !== "agents" || !Array.isArray(items)) return own;
    return [
      ...own,
      ...items.flatMap((item: unknown, index): [string, number][] => {
        const memory = Predicate.hasProperty(item, "memory")
          ? overLimit(item.memory)
          : undefined;
        return memory === undefined
          ? []
          : [[`agents ${String(index)} memory`, memory]];
      }),
    ];
  });

/**
 * A list over the format's limit, refused with the limit and the fix rather
 * than a schema issue: a larger set-up splits into files of the same origin.
 */
const checkLength = (
  document: unknown,
): Effect.Effect<unknown, CliArgumentError> => {
  const [first] = longLists(document);
  return first === undefined
    ? Effect.succeed(document)
    : Effect.fail(
        refused(
          `${first[0]} has ${String(first[1])} items; a list holds at most ${String(MAX_MIGRATION_ITEMS)}; split the file into several files with the same origin`,
        ),
      );
};

/** The format's fields of a JSON document, once its tag is the one this CLI reads. */
const decodeTagged = (
  document: unknown,
): Effect.Effect<MigrationFile, CliArgumentError> =>
  Predicate.hasProperty(document, "schema") &&
  document.schema !== MIGRATION_SCHEMA
    ? Effect.fail(OTHER_VERSION)
    : Effect.mapError(decodeFile(document), ({ issue }) =>
        refused(issuesOf(issue)),
      );

/**
 * A migration file's decoded content: the JSON, the format's fields, and the
 * rules between items. A refusal names the item by its list and position and
 * the field, and never prints a value from the file.
 */
export const parseMigrationFile = (
  content: string,
): Effect.Effect<MigrationFile, CliArgumentError> =>
  decodeJson(content).pipe(
    Effect.mapError(() => invalid("The migration file is not valid JSON.")),
    Effect.flatMap(checkLength),
    Effect.flatMap(decodeTagged),
    Effect.flatMap((file) => {
      const [problem] = [
        ...repeated(file),
        ...unresolved(file),
        ...incomplete(file),
      ];
      return problem === undefined
        ? Effect.succeed(file)
        : Effect.fail(refused(problem));
    }),
  );
