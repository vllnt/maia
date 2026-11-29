import { createHash } from "node:crypto";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { type ConnectionSystemPreviewResult, EXECUTOR_IDS } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { decodeJsonText } from "../command-line/emit/index.js";
import { CliArgumentError } from "../command-line/input/index.js";

/** Most bytes of a setup file the CLI reads before it refuses. */
const SETUP_FILE_BYTES = 8192;

const executor = Schema.Literals([EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.codex]);

/**
 * The file `maia setup --config` reads (HLS-2): the choices the interactive
 * setup asks, and the installed CLIs the host must end with in use. It holds
 * no secret and has no field that takes one.
 */
export const setupFileSchema = Schema.Struct({
  /** The installed CLIs this setup must end with in use. */
  executors: Schema.Array(executor).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(2),
    Schema.isUnique(),
  ),
  /** Session slots of an account this setup creates, as `--max-sessions`. */
  maxSessions: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 64, minimum: 1 })),
  ),
  /** The version of this format. */
  version: Schema.Literal(1),
});

/** What a setup file declares. */
export type SetupFile = typeof setupFileSchema.Type;

const stepSchema = Schema.Struct({
  /** The command a person runs for a step the run cannot do, where one exists. */
  command: Schema.optional(Schema.String),
  executor,
  /**
   * `change`: the run does it; `done`: already so; `needs-person`: a CLI the
   * file lists that setup must leave alone; `skipped`: one it does not list.
   */
  state: Schema.Literals(["change", "done", "needs-person", "skipped"]),
  step: Schema.Literals(["account", "executable", "use"]),
  text: Schema.String,
});

const planSchema = Schema.Struct({
  /** One digest over the file's choices, the steps and the Node's input digest. */
  digest: Schema.String,
  file: setupFileSchema,
  /** The command that runs the remaining steps, after a failure or a person's step. */
  resume: Schema.String,
  steps: Schema.Array(stepSchema),
});

type SetupStep = typeof stepSchema.Type;
/** The plan of a setup from a file: its steps and their digest. */
export type SetupPlan = typeof planSchema.Type;

type SetupItem = ConnectionSystemPreviewResult["items"][number];

/** The resume command names no path: the caller knows its own file. */
const RESUME = "maia setup --non-interactive --config <path> --yes";

const invalidFile = (problem: string) =>
  new CliArgumentError(`Option '--config' ${problem}.`);

const decodeFile = Schema.decodeUnknownEffect(setupFileSchema, {
  onExcessProperty: "error",
});
const decodePlan = Schema.decodeUnknownEffect(planSchema, {
  onExcessProperty: "error",
});

const readText = (path: string): Effect.Effect<string, CliArgumentError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "File" || Number(info.size) > SETUP_FILE_BYTES)
      return yield* invalidFile(
        `must name a file of at most ${String(SETUP_FILE_BYTES)} bytes`,
      );
    return yield* fs.readFileString(path);
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(invalidFile("must name a readable UTF-8 file")),
    ),
    Effect.provide(NodeFileSystem.layer),
  );

/** The first key of a document that the format lacks. A key's name is no value of the file. */
const unknownKey = (value: unknown): string | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.keys(value).find((key) => !(key in setupFileSchema.fields))
    : undefined;

/**
 * Reads and checks the setup file. An unknown key is a usage error that names
 * the key; a second version or a value out of range is one too. None repeats
 * a value of the file.
 */
export const readSetupFile = (
  path: string,
): Effect.Effect<SetupFile, CliArgumentError> =>
  readText(path).pipe(
    Effect.flatMap((text) =>
      decodeJsonText(text, () => invalidFile("must hold one JSON document")),
    ),
    Effect.flatMap((value) => {
      const key = unknownKey(value);
      return key === undefined
        ? Effect.mapError(decodeFile(value), () =>
            invalidFile(
              'must hold { "version": 1, "executors": [one or two of "claude-code", "codex-cli"], "maxSessions"?: 1 to 64 } and no other key',
            ),
          )
        : Effect.fail(
            invalidFile(
              `must not hold the key ${JSON.stringify(key)}; its keys are "version", "executors" and "maxSessions"`,
            ),
          );
    }),
  );

/** The file's choices in one order, whatever order the file wrote them in. */
const normalized = (file: SetupFile): readonly unknown[] => [
  file.version,
  file.executors.toSorted(),
  file.maxSessions ?? "",
];

const digestOf = (
  file: SetupFile,
  steps: readonly SetupStep[],
  inputDigest: unknown,
): string =>
  `sha256:${createHash("sha256")
    .update(
      JSON.stringify([
        "maia.setup.plan/v1",
        normalized(file),
        steps.map((step) => [
          step.executor,
          step.step,
          step.state,
          step.text,
          step.command ?? "",
        ]),
        inputDigest,
      ]),
    )
    .digest("hex")}`;

/** The vendor's own sign-in and its status: a browser sign-in needs a person. */
const SIGN_IN = {
  [EXECUTOR_IDS.claudeCode]: ["claude auth login", "claude auth status"],
  [EXECUTOR_IDS.codex]: ["codex login", "codex login status"],
} as const;

/** The command a person runs for a CLI setup must leave alone, where one exists. */
const personCommand = (item: SetupItem): string | undefined => {
  if (item.reason === "signed-out") return SIGN_IN[item.executor][0];
  if (item.reason === "auth-unknown") return SIGN_IN[item.executor][1];
  if (item.reason === "name-taken") return "maia connection list";
  return item.reason === "settings-endpoint" ||
    item.reason === "env-key-endpoint"
    ? item.endpoint?.hint
    : undefined;
};

const leftAlone = (
  file: SetupFile,
  item: SetupItem,
  describe: (item: SetupItem) => string,
): SetupStep => {
  const command = personCommand(item);
  return {
    ...(command === undefined ? {} : { command }),
    executor: item.executor,
    state: file.executors.includes(item.executor) ? "needs-person" : "skipped",
    step: "use",
    text: describe(item),
  };
};

/** The steps of one CLI: why setup leaves it alone, or its executable and account. */
const stepsOf = (
  file: SetupFile,
  item: SetupItem,
  describe: (item: SetupItem) => string,
): readonly SetupStep[] => {
  const { connection, executable, executor: name } = item;
  if (connection === undefined || executable === undefined)
    return [leftAlone(file, item, describe)];
  const sessions = `${String(connection.maxConcurrentSessions)} Sessions`;
  return [
    {
      executor: name,
      state: executable.action === "approve" ? "change" : "done",
      step: "executable",
      text: `approve the installed build ${executable.version ?? "(version unknown)"}`,
    },
    {
      executor: name,
      state: connection.action === "create" ? "change" : "done",
      step: "account",
      text: `${connection.action === "create" ? "create" : "use"} account ${connection.name} (system default, ${sessions})`,
    },
  ];
};

/**
 * The plan of a setup from a file: the Node's preview as steps, and one
 * digest over them. `describe` says why setup leaves a CLI alone.
 */
export const planSetup = (
  file: SetupFile,
  preview: ConnectionSystemPreviewResult,
  describe: (item: SetupItem) => string,
): SetupPlan => {
  const steps = preview.items.flatMap((item) => stepsOf(file, item, describe));
  return {
    digest: digestOf(file, steps, preview.inputDigest),
    file,
    resume: RESUME,
    steps,
  };
};

const stalePlan = () =>
  new CliArgumentError(
    "The piped plan does not match its digest or the file; preview again with '--config <path> --dry-run'.",
  );

/**
 * The plan a piped preview carries, checked before any confirmation: its
 * digest covers its own content, and its choices are those of the preview and
 * of the file, when `--config` names one. A preview without a plan confirms as
 * before, unless a file asks for one.
 */
export const pipedPlan = (
  preview: object,
  file: SetupFile | undefined,
): Effect.Effect<SetupPlan | undefined, CliArgumentError> =>
  Effect.gen(function* () {
    const carried: unknown = Reflect.get(preview, "plan");
    if (carried === undefined && file === undefined) return;
    const plan = yield* Effect.mapError(decodePlan(carried), stalePlan);
    const matches =
      plan.digest ===
        digestOf(plan.file, plan.steps, Reflect.get(preview, "inputDigest")) &&
      plan.file.maxSessions === Reflect.get(preview, "maxConcurrentSessions") &&
      (file === undefined ||
        JSON.stringify(normalized(file)) ===
          JSON.stringify(normalized(plan.file)));
    return matches ? plan : yield* stalePlan();
  });

const STATES = {
  change: "to do",
  done: "done",
  ["needs-person"]: "needs a person",
  skipped: "skipped",
} as const;

const stepText = ({ command, executor: name, state, text }: SetupStep) =>
  `  ${name}: ${STATES[state]}, ${text}${command === undefined ? "" : `; run '${command}'`}\n`;

/** The plan as a person reads it: one line per step, then its digest. */
export const planText = (plan: SetupPlan): string =>
  `Plan ${plan.digest}:\n${plan.steps.map(stepText).join("")}`;

type PersonError = {
  readonly code: "resource_not_found";
  readonly message: string;
  readonly retryable: false;
};

/** What the run reports when a CLI the file lists waits for a person, if one does. */
export const personError = (plan: SetupPlan): PersonError | undefined => {
  const waiting = plan.steps.filter((step) => step.state === "needs-person");
  return waiting.length === 0
    ? undefined
    : {
        code: "resource_not_found",
        message: `Setup needs a person for ${waiting
          .map(
            ({ command, executor: name, text }) =>
              `${name} (${text}${command === undefined ? "" : `; run '${command}'`})`,
          )
          .join(" and ")}; then run '${plan.resume}'.`,
        retryable: false,
      };
};
