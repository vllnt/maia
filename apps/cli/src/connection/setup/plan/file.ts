import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { EXECUTOR_IDS } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { decodeJsonText } from "../../../command-line/emit/index.js";
import { CliArgumentError } from "../../../command-line/input/index.js";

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

export const planSchema = Schema.Struct({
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

export type SetupStep = typeof stepSchema.Type;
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

const invalidFile = (problem: string) =>
  new CliArgumentError(`Option '--config' ${problem}.`);

const decodeFile = Schema.decodeUnknownEffect(setupFileSchema, {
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
