import { connectionSystemConfirmParametersSchema } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  askToConfirm,
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  EXIT_CANCELLED,
  exitCodeOf,
  parseOptions,
  promptOrRefuse,
  readPipedPreview,
  reportError,
  requestedTwoPhaseMode,
  requirePositionals,
  TWO_PHASE_FLAGS,
  writeSuccess,
} from "../../command-line/index.js";
import { commandIdentifier } from "../../local-node/index.js";
import { reportSetupFailure, required, write } from "../node-call/index.js";

import {
  personError,
  pipedPlan,
  planSetup,
  readSetupFile,
  type SetupFile,
  type SetupPlan as FilePlan,
  type SetupProject,
} from "./plan/index.js";
import { applyProject, readProject, recheckProject } from "./project/index.js";
import {
  type Applied,
  confirmedText,
  hasWork,
  markPreview,
  previewText,
  type SetupPlan,
  skipText,
  withCapacityNotes,
  withCommand,
} from "./text.js";

/**
 * Writes the result. When the file lists a CLI that waits for a person, the
 * result still prints, beside `ok: false` and the failure, and the exit code
 * is that failure's.
 */
const finish = (
  context: CommandContext,
  shown: {
    readonly output: { readonly command: string; readonly result: unknown };
    readonly text: string;
  },
  plan?: FilePlan,
): number => {
  const error = plan === undefined ? undefined : personError(plan);
  if (error === undefined) {
    write(context, shown.output, shown.text);
    return 0;
  }
  writeSuccess(
    shown.output,
    { ...context, error, ok: false },
    () => shown.text,
  );
  if (!context.json) context.io.stderr(`maia: ${error.message}\n`);
  return exitCodeOf(error);
};

const readSetup = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--config", "--max-sessions"]),
    new Set(["--no-project", "--non-interactive", ...TWO_PHASE_FLAGS]),
  );
  requirePositionals(parsed.positionals, 0);
  const sessions = parsed.options.get("--max-sessions");
  if (
    sessions !== undefined &&
    !/^(?:[1-9]|[1-5][0-9]|6[0-4])$/u.test(sessions)
  )
    throw new CliArgumentError("--max-sessions must be 1 to 64.");
  const config = parsed.options.get("--config");
  if (config !== undefined && sessions !== undefined)
    throw new CliArgumentError(
      "Use one of '--config' or '--max-sessions': the file declares the cap.",
    );
  return {
    commandId: parsed.options.get("--command-id"),
    config,
    maxConcurrentSessions:
      sessions === undefined ? undefined : Number(sessions),
    /** `--no-project`: register no Project and grant none, even inside a Git repository. */
    noProject: parsed.flags.has("--no-project"),
    requested: requestedTwoPhaseMode(parsed.flags),
    /** `--non-interactive`: no person answers, whatever the terminal is. */
    unattended: parsed.flags.has("--non-interactive"),
  };
};

/**
 * The confirmation binds the preview's digest and proof, and the cap it
 * previewed. With a plan, a refusal names the command that runs the rest.
 */
const confirm = (context: CommandContext, preview: object, plan?: FilePlan) =>
  Effect.gen(function* () {
    const parameters = yield* confirmParameters(
      connectionSystemConfirmParametersSchema,
      preview,
      ["integrations", "items", "notes", "plan"],
    );
    const hint =
      plan === undefined
        ? undefined
        : `Steps already done stay done; run '${plan.resume}' for the rest.`;
    yield* recheckProject(context, plan);
    const result = yield* required(
      context.dependencies.confirmSystemConnections?.(parameters),
      hint,
    );
    const project =
      plan === undefined || hint === undefined
        ? undefined
        : yield* applyProject({ confirmed: result, context, hint }, plan);
    return { ...(project === undefined ? {} : { project }), result };
  });

/**
 * The Node's preview, with the cap of the file or of `--max-sessions`, and
 * the plan over it and the working directory's Project.
 */
const preview = (
  context: CommandContext,
  input: ReturnType<typeof readSetup>,
  file: SetupFile | undefined,
) => {
  const sessions = file?.maxSessions ?? input.maxConcurrentSessions;
  return Effect.gen(function* () {
    const commandId = yield* commandIdentifier(input.commandId);
    const plan = yield* required(
      context.dependencies.previewSystemConnections?.({
        commandId,
        // A setup file names vendor CLIs alone, so a run from one approves no pi.
        ...(file === undefined ? { includeIntegrations: true } : {}),
        ...(sessions === undefined ? {} : { maxConcurrentSessions: sessions }),
      }),
    );
    const project: SetupProject = yield* readProject(context, {
      noProject: input.noProject,
      usable: plan.items.some((item) => item.connection !== undefined),
    });
    return {
      ...withCapacityNotes(plan, sessions),
      plan: planSetup(
        { ...(file === undefined ? {} : { file }), project },
        plan,
        skipText,
      ),
    };
  });
};

/**
 * A plan with nothing to confirm: done when a CLI is in use, otherwise a
 * `resource_not_found` failure (exit 66) whose message lists why setup
 * skipped each CLI, so the exit code and `ok` always agree.
 */
const settled = (context: CommandContext, plan: SetupPlan): number => {
  if (
    plan.plan.file !== undefined ||
    [...plan.items, ...(plan.integrations ?? [])].some(
      (item) => item.reason === undefined,
    )
  ) {
    const waits = personError(plan.plan) !== undefined;
    return finish(
      context,
      {
        output: { command: "setup", result: { preview: markPreview(plan) } },
        text: `${previewText(plan)}${waits ? "" : "Already set up.\n"}`,
      },
      plan.plan,
    );
  }
  if (!context.json) context.io.stdout(previewText(plan));
  const reasons = [...plan.items, ...(plan.integrations ?? [])]
    .map((item) => `${item.executor} ${withCommand(plan.plan, item)}`)
    .join("; ");
  return reportError(
    {
      code: "resource_not_found",
      message: `No installed CLI is usable: ${reasons}.`,
      retryable: false,
    },
    context,
  );
};

/** `preview`: the one this run made; `carried`: the plan of one piped back. */
const writeConfirmed = (
  context: CommandContext,
  applied: Applied,
  { carried, preview: plan }: { carried?: FilePlan; preview?: SetupPlan } = {},
): number => {
  const steps = plan?.plan ?? carried;
  return finish(
    context,
    {
      output: {
        command: "setup",
        result: {
          ...(plan === undefined ? {} : { preview: markPreview(plan) }),
          ...applied,
        },
      },
      text: confirmedText(applied, steps),
    },
    steps,
  );
};

const writeDryRun = (context: CommandContext, plan: SetupPlan): number => {
  const config = plan.plan.file === undefined ? "" : " --config <path>";
  write(
    context,
    { command: "connection.system.preview", result: markPreview(plan) },
    hasWork(plan)
      ? `${previewText(plan)}Confirm with: maia --json setup${config} --dry-run | maia setup${config} --confirm-stdin\n`
      : `${previewText(plan)}Nothing to confirm.\n`,
  );
  return 0;
};

/** Confirms a preview piped back, once its plan matches its digest, the file and `--no-project`. */
const confirmPiped = (
  context: CommandContext,
  choices: Parameters<typeof pipedPlan>[1],
) =>
  Effect.gen(function* () {
    const piped = yield* readPipedPreview(context);
    const carried = yield* pipedPlan(piped, choices);
    if (
      carried !== undefined &&
      !carried.steps.some((step) => step.state === "change") &&
      personError(carried) === undefined
    )
      return reportError(
        {
          code: "resource_not_found",
          message: "The piped preview has nothing to confirm.",
          retryable: false,
        },
        context,
      );
    const applied = yield* confirm(context, piped, carried);
    return writeConfirmed(context, applied, { carried });
  });

/** Confirms a preview this run made: `--yes` did, or a person answers. */
const confirmFresh = (
  context: CommandContext,
  plan: SetupPlan,
  mode: "prompt" | "yes",
) =>
  Effect.gen(function* () {
    if (!context.json) context.io.stdout(previewText(plan));
    if (mode === "prompt" && !(yield* askToConfirm(context, "Use them?"))) {
      context.io.stderr("Cancelled; nothing changed.\n");
      return EXIT_CANCELLED;
    }
    const applied = yield* confirm(context, plan, plan.plan);
    return writeConfirmed(context, applied, { preview: plan });
  });

/**
 * `maia setup`: the Node previews what Maia will use, a person confirms (or
 * `--yes`), then the Node sets it up. Inside a Git repository the plan also
 * registers its root as a Project and grants that Project each account setup
 * uses; `--no-project` leaves it out. `--dry-run` prints the preview and
 * `--confirm-stdin` confirms one piped back. `--config` takes the choices
 * from a file; `--non-interactive` never asks.
 */
export const runSetup = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readSetup(tokens);
    const { config, noProject, requested, unattended } = input;
    const file =
      config === undefined ? undefined : yield* readSetupFile(config);
    if (requested === "confirm-stdin")
      return yield* confirmPiped(context, {
        ...(file === undefined ? {} : { file }),
        noProject,
      });
    const plan = yield* preview(context, input, file);
    if (requested === "dry-run") return writeDryRun(context, plan);
    if (!hasWork(plan)) return settled(context, plan);
    const asks = unattended
      ? { ...context, io: { ...context.io, interactive: false } }
      : context;
    return yield* confirmFresh(
      context,
      plan,
      requested ?? promptOrRefuse(asks),
    );
  }).pipe(Effect.catch(reportSetupFailure(context)));
