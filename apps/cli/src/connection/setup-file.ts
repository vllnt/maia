import { createHash } from "node:crypto";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { EXECUTOR_SIGN_IN } from "@maiaos/client-core/status-tone";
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
  /** The CLI of the step, pi's approval included; a `project` step has none. */
  executor: Schema.optional(
    Schema.Literals([
      EXECUTOR_IDS.claudeCode,
      EXECUTOR_IDS.codex,
      EXECUTOR_IDS.pi,
    ]),
  ),
  /**
   * `change`: the run does it; `done`: already so; `needs-person`: a CLI the
   * file lists that setup must leave alone; `skipped`: one it does not list.
   */
  state: Schema.Literals(["change", "done", "needs-person", "skipped"]),
  step: Schema.Literals(["account", "executable", "grant", "project", "use"]),
  text: Schema.String,
});

/** The Git repository root setup registers as a Project, or the Project it already is. */
const projectSchema = Schema.Struct({
  name: Schema.String,
  /** A path on the Node's own machine, the one setup runs on. */
  path: Schema.String,
  pathScope: Schema.Literal("node-local"),
  projectId: Schema.optional(Schema.String),
});

const planSchema = Schema.Struct({
  /** One digest over the file's choices, the steps, the Project and the Node's input digest. */
  digest: Schema.String,
  file: Schema.optional(setupFileSchema),
  /** Why the plan has no Project step, when it has none. */
  noProject: Schema.optional(Schema.String),
  project: Schema.optional(projectSchema),
  /** The command that runs the remaining steps, after a failure or a person's step. */
  resume: Schema.String,
  steps: Schema.Array(stepSchema),
});

type SetupStep = typeof stepSchema.Type;
/** The plan of a setup: its steps and their digest. */
export type SetupPlan = typeof planSchema.Type;

/**
 * What setup found of the working directory: the repository root it
 * registers, with the Project and the accounts that Project grants once the
 * Node knows it, or why it registers none.
 */
export type SetupProject =
  | {
      /** The accounts the Project already grants. */
      readonly granted: readonly string[];
      readonly name: string;
      readonly path: string;
      readonly projectId?: string;
    }
  | { readonly skipped: string };

type SetupItem = ConnectionSystemPreviewResult["items"][number];
type IntegrationItem = NonNullable<
  ConnectionSystemPreviewResult["integrations"]
>[number];
/** Why setup leaves an item alone, in a person's words. */
type Describe = (item: IntegrationItem | SetupItem) => string;

/** The resume command names no path: the caller knows its own file. */
const resumeOf = (file: SetupFile | undefined): string =>
  `maia setup --non-interactive${file === undefined ? "" : " --config <path>"} --yes`;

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
  plan: Omit<SetupPlan, "digest" | "resume">,
  inputDigest: unknown,
): string =>
  `sha256:${createHash("sha256")
    .update(
      JSON.stringify([
        "maia.setup.plan/v2",
        plan.file === undefined ? "" : normalized(plan.file),
        plan.steps.map((step) => [
          step.executor ?? "",
          step.step,
          step.state,
          step.text,
          step.command ?? "",
        ]),
        plan.project === undefined
          ? ""
          : [
              plan.project.name,
              plan.project.path,
              plan.project.projectId ?? "",
            ],
        plan.noProject ?? "",
        inputDigest,
      ]),
    )
    .digest("hex")}`;

/** The command a person runs for a CLI setup must leave alone, where one exists. */
const personCommand = (item: SetupItem): string | undefined => {
  if (item.reason === "signed-out")
    return EXECUTOR_SIGN_IN[item.executor].login;
  if (item.reason === "auth-unknown")
    return EXECUTOR_SIGN_IN[item.executor].status;
  if (item.reason === "name-taken") return "maia connection list";
  return item.reason === "settings-endpoint" ||
    item.reason === "env-key-endpoint"
    ? item.endpoint?.hint
    : undefined;
};

const leftAlone = (
  file: SetupFile | undefined,
  item: SetupItem,
  describe: Describe,
): SetupStep => {
  const command = personCommand(item);
  return {
    ...(command === undefined ? {} : { command }),
    executor: item.executor,
    state:
      file?.executors.includes(item.executor) === true
        ? "needs-person"
        : "skipped",
    step: "use",
    text: describe(item),
  };
};

/** The steps of one CLI: why setup leaves it alone, or its executable and account. */
const stepsOf = (
  file: SetupFile | undefined,
  item: SetupItem,
  describe: Describe,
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

/** pi's one step, its approval: it signs in through a gateway account, which setup leaves to a person. */
const integrationStep = (
  item: IntegrationItem,
  describe: Describe,
): SetupStep =>
  item.executable === undefined
    ? {
        executor: item.executor,
        state: "skipped",
        step: "executable",
        text: describe(item),
      }
    : {
        executor: item.executor,
        state: item.executable.action === "approve" ? "change" : "done",
        step: "executable",
        text: `approve the installed build ${item.executable.version ?? "(version unknown)"}`,
      };

type FoundProject = Extract<SetupProject, { readonly path: string }>;

/** One grant per account setup uses, to this Project alone; done when the Project grants it already. */
const grantSteps = (
  project: FoundProject,
  preview: ConnectionSystemPreviewResult,
): readonly SetupStep[] =>
  preview.items.flatMap(({ connection, executor: name }): SetupStep[] =>
    connection === undefined
      ? []
      : [
          {
            executor: name,
            state:
              connection.action === "existing" &&
              project.projectId !== undefined &&
              project.granted.includes(connection.connectionId)
                ? "done"
                : "change",
            step: "grant",
            text: `grant account ${connection.name} to Project ${project.name}`,
          },
        ],
  );

/** Register the repository root unless the Node knows its Project, then grant that Project each account. */
const projectSteps = (
  project: FoundProject,
  preview: ConnectionSystemPreviewResult,
): readonly SetupStep[] => [
  project.projectId === undefined
    ? {
        state: "change",
        step: "project",
        text: `register ${project.path} as Project ${project.name}`,
      }
    : {
        state: "done",
        step: "project",
        text: `use Project ${project.name} (${project.projectId})`,
      },
  ...grantSteps(project, preview),
];

/** The plan's Project, or why it has none. */
const projectOf = (project: SetupProject) =>
  "skipped" in project
    ? { noProject: project.skipped }
    : {
        project: {
          name: project.name,
          path: project.path,
          pathScope: "node-local" as const,
          ...(project.projectId === undefined
            ? {}
            : { projectId: project.projectId }),
        },
      };

/**
 * The plan of a setup: the Node's preview as steps, then the Project's, and
 * one digest over them. `describe` says why setup leaves a CLI alone.
 */
export const planSetup = (
  {
    file,
    project,
  }: { readonly file?: SetupFile; readonly project: SetupProject },
  preview: ConnectionSystemPreviewResult,
  describe: Describe,
): SetupPlan => {
  const plan = {
    ...(file === undefined ? {} : { file }),
    ...projectOf(project),
    steps: [
      ...preview.items.flatMap((item) => stepsOf(file, item, describe)),
      ...(preview.integrations ?? []).map((item) =>
        integrationStep(item, describe),
      ),
      ...("skipped" in project ? [] : projectSteps(project, preview)),
    ],
  };
  return {
    ...plan,
    digest: digestOf(plan, preview.inputDigest),
    resume: resumeOf(file),
  };
};

const stalePlan = () =>
  new CliArgumentError(
    "The piped plan does not match its digest or the file; preview again with '--dry-run'.",
  );

/** What a piped plan must keep: its digest, the preview's cap, the file's choices and `--no-project`. */
type PipedChoices = { readonly file?: SetupFile; readonly noProject: boolean };

const matches = (
  plan: SetupPlan,
  preview: object,
  { file, noProject }: PipedChoices,
): boolean =>
  plan.digest === digestOf(plan, Reflect.get(preview, "inputDigest")) &&
  (plan.file === undefined ||
    plan.file.maxSessions === Reflect.get(preview, "maxConcurrentSessions")) &&
  !(noProject && plan.project !== undefined) &&
  (file === undefined ||
    (plan.file !== undefined &&
      JSON.stringify(normalized(file)) ===
        JSON.stringify(normalized(plan.file))));

/**
 * The plan a piped preview carries, checked before any confirmation: its
 * digest covers its own content, and its choices match those of the preview,
 * of the file when `--config` names one, and of `--no-project`. A preview
 * without a plan confirms its accounts as before, unless a file asks for one.
 */
export const pipedPlan = (
  preview: object,
  choices: PipedChoices,
): Effect.Effect<SetupPlan | undefined, CliArgumentError> =>
  Effect.gen(function* () {
    const carried: unknown = Reflect.get(preview, "plan");
    if (carried === undefined && choices.file === undefined) return;
    const plan = yield* Effect.mapError(decodePlan(carried), stalePlan);
    return matches(plan, preview, choices) ? plan : yield* stalePlan();
  });

const STATES = {
  change: "to do",
  done: "done",
  ["needs-person"]: "needs a person",
  skipped: "skipped",
} as const;

const stepText = ({ command, executor: name, state, text }: SetupStep) =>
  `  ${name ?? "project"}: ${STATES[state]}, ${text}${command === undefined ? "" : `; run '${command}'`}\n`;

/** The plan as a person reads it: its digest, one line per step, then why it has no Project step. */
export const planText = (plan: SetupPlan): string =>
  `Plan ${plan.digest}:\n${plan.steps.map(stepText).join("")}${plan.noProject === undefined ? "" : `  project: none, ${plan.noProject}\n`}`;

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
              `${name ?? "project"} (${text}${command === undefined ? "" : `; run '${command}'`})`,
          )
          .join(" and ")}; then run '${plan.resume}'.`,
        retryable: false,
      };
};
