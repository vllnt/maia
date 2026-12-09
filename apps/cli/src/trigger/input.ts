import {
  CliArgumentError,
  type OptionSpec,
  parseOptionsWith,
  readDuration,
  readPageSize,
  requirePositionals,
} from "../command-line/input/index.js";

const NONE: OptionSpec = {
  allowed: new Set(),
  allowedFlags: new Set(),
  repeatable: new Set(),
};

/** The options each command takes; `trigger create` repeats `--topic`. */
export const TRIGGER_OPTIONS = {
  cancel: { ...NONE, allowed: new Set(["--command-id"]) },
  create: {
    allowed: new Set([
      "--at",
      "--command-id",
      "--delivery",
      "--every",
      "--expires",
      "--link",
      "--max-fires",
      "--note",
      "--source",
      "--target",
      "--topic",
      "--until",
    ]),
    allowedFlags: new Set(["--repeat"]),
    repeatable: new Set(["--topic"]),
  },
  list: {
    ...NONE,
    allowed: new Set(["--limit", "--project", "--session", "--state"]),
  },
  show: NONE,
} satisfies Record<string, OptionSpec>;

/** The most minutes `--every` and `--expires` take: one week. */
const MAX_MINUTES = 10_080;

/** A duration in whole minutes, such as `30m` or `2h`, from `min` minutes to one week. */
const readMinutes = (
  value: string | undefined,
  option: "--every" | "--expires",
  min: number,
) => {
  if (value === undefined) return;
  const seconds = readDuration(value, option, {
    max: MAX_MINUTES * 60,
    min: min * 60,
  });
  if (seconds % 60 !== 0)
    throw new CliArgumentError(
      `Option '${option}' must be whole minutes, such as 30m or 2h.`,
    );
  return seconds / 60;
};

const readMaxFires = (value: string | undefined) => {
  if (value === undefined) return;
  if (!/^(?:[1-9]\d?|100)$/u.test(value))
    throw new CliArgumentError(
      "Option '--max-fires' must be a count from 1 to 100.",
    );
  return Number(value);
};

const INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u;

/** An instant with its offset, such as `2026-12-08T09:00Z`, as the UTC text the Node compares. */
const readInstant = (value: string | undefined) => {
  if (value === undefined) return;
  const millis = INSTANT.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(millis))
    throw new CliArgumentError(
      "Option '--at' must be a timestamp with its offset, such as 2026-12-08T09:00Z.",
    );
  return new Date(millis).toISOString();
};

/** Refuses the options `source` does not take. */
const refuseOthers = (
  given: (option: string) => boolean,
  options: readonly string[],
  source: string,
) => {
  const extra = options.find(given);
  if (extra !== undefined)
    throw new CliArgumentError(
      `Option '${extra}' does not apply to a ${source} trigger.`,
    );
};

/** A value the person named, or none, under its parameter name. */
const named = <TValue>(key: string, value: TValue | undefined) =>
  value === undefined ? {} : { [key]: value };

type Parsed = ReturnType<typeof parseOptionsWith>;

/** A `session` trigger's target, its topics and whether it repeats. */
const sessionFields = ({ flags, options }: Parsed) => {
  const target = options.get("--target");
  const topics = options.get("--topic");
  if (target === undefined || topics === undefined)
    throw new CliArgumentError(
      "A session trigger names '--target' and at least one '--topic'.",
    );
  return {
    ...(flags.has("--repeat") ? { repeat: true } : {}),
    source: "session",
    target: { sessionId: target },
    topics: topics.split(","),
  };
};

/** A `time` trigger's instant or interval. */
const timeFields = ({ options }: Parsed) => ({
  ...named("at", readInstant(options.get("--at"))),
  ...named("everyMinutes", readMinutes(options.get("--every"), "--every", 5)),
  source: "time",
});

/** A `pull_request` trigger's link, and its topics or `until merged`, or both. */
const pullRequestFields = ({ flags, options }: Parsed) => {
  const link = options.get("--link");
  const topics = options.get("--topic");
  const until = options.get("--until");
  if (link === undefined || (topics === undefined && until === undefined))
    throw new CliArgumentError(
      "A pull_request trigger names '--link' and at least one '--topic', or '--until merged'.",
    );
  if (until !== undefined && until !== "merged")
    throw new CliArgumentError("Option '--until' must be merged.");
  return {
    ...(flags.has("--repeat") ? { repeat: true } : {}),
    source: "pull_request",
    target: { linkId: link },
    ...(topics === undefined ? {} : { topics: topics.split(",") }),
    ...named("until", until),
  };
};

/** What each source reads, and the options that belong to another one. */
const SOURCES = {
  ["pull_request"]: {
    fields: pullRequestFields,
    refused: ["--at", "--every", "--target"],
  },
  session: {
    fields: sessionFields,
    refused: ["--at", "--every", "--link", "--until"],
  },
  time: {
    fields: timeFields,
    refused: ["--target", "--topic", "--repeat", "--link", "--until"],
  },
} as const;

const isSource = (source: string | undefined): source is keyof typeof SOURCES =>
  source !== undefined && Object.hasOwn(SOURCES, source);

/**
 * `trigger create <session-id> --source <session|time|pull_request> ...`. A
 * `session` trigger names `--target` and at least one `--topic`; a `time`
 * trigger names `--at` or `--every`; a `pull_request` trigger names `--link`
 * and at least one `--topic`, or `--until merged`. The SDK schema checks
 * the topics, the delivery and the rest.
 */
export const readTriggerCreate = (tokens: readonly string[]) => {
  const parsed = parseOptionsWith(tokens, TRIGGER_OPTIONS.create);
  const { flags, options, positionals } = parsed;
  requirePositionals(positionals, 1);
  const source = options.get("--source");
  if (!isSource(source))
    throw new CliArgumentError(
      "Option '--source' must be session, time or pull_request.",
    );
  const { fields, refused } = SOURCES[source];
  refuseOthers(
    (option) => options.has(option) || flags.has(option),
    refused,
    source,
  );
  return {
    commandId: options.get("--command-id"),
    ...named("delivery", options.get("--delivery")),
    ...named(
      "expiresInMinutes",
      readMinutes(options.get("--expires"), "--expires", 1),
    ),
    ...named("maxFires", readMaxFires(options.get("--max-fires"))),
    ...named("note", options.get("--note")),
    sessionId: positionals[0] ?? "",
    ...fields(parsed),
  };
};

/** `trigger list [--session <session-id> | --project <project-id>] [--state <state>] [--limit <1..200>]`. */
export const readTriggerList = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(
    tokens,
    TRIGGER_OPTIONS.list,
  );
  requirePositionals(positionals, 0);
  const projectId = options.get("--project");
  const sessionId = options.get("--session");
  if (projectId !== undefined && sessionId !== undefined)
    throw new CliArgumentError(
      "Name at most one of '--session' and '--project'.",
    );
  const limit = options.get("--limit");
  return {
    ...(limit === undefined ? {} : { limit: readPageSize(limit, 200) }),
    ...named("projectId", projectId),
    ...named("sessionId", sessionId),
    ...named("state", options.get("--state")),
  };
};

/** `trigger show <trigger-id>`. */
export const readTriggerShow = (tokens: readonly string[]) => {
  const { positionals } = parseOptionsWith(tokens, TRIGGER_OPTIONS.show);
  requirePositionals(positionals, 1);
  return { triggerId: positionals[0] ?? "" };
};

/** `trigger cancel <trigger-id>... [--command-id <id>]`: exact IDs, at least one. */
export const readTriggerCancel = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(
    tokens,
    TRIGGER_OPTIONS.cancel,
  );
  if (positionals.length === 0)
    throw new CliArgumentError("Name at least one trigger ID.");
  return { commandId: options.get("--command-id"), triggerIds: positionals };
};
