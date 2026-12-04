import {
  type ConnectionExecutor,
  EXECUTOR_IDS,
  type HarnessChangeBlockedReason,
  harnessInstallConfirmParametersSchema,
  type HarnessInstallConfirmResult,
  type HarnessInstallPreviewResult,
  type HarnessUpdateConfirmResult,
  type HarnessUpdatePreviewResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  askToConfirm,
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  EXIT_CANCELLED,
  jsonLine,
  type ParsedOptions,
  parseOptions,
  promptOrRefuse,
  readPipedPreview,
  requestedTwoPhaseMode,
  requirePositionals,
  TWO_PHASE_FLAGS,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";

import { required } from "./setup-project.js";
import { reportSetupFailure } from "./system.js";

type Kind = "install" | "update";
type Preview = HarnessInstallPreviewResult | HarnessUpdatePreviewResult;
type Ready = Extract<Preview, { readonly state: "ready" }>;
type Blocked = Extract<Preview, { readonly state: "blocked" }>;
type Confirmed = HarnessInstallConfirmResult | HarnessUpdateConfirmResult;

/** Why there is nothing to confirm; true when nothing needed doing. */
const BLOCKED: Record<HarnessChangeBlockedReason, readonly [string, boolean]> =
  {
    ["already-installed"]: ["is already installed; nothing changed.", true],
    ["installed-another-way"]: [
      "was installed another way; update it the same way.",
      false,
    ],
    ["no-eligible-version"]: [
      "has no newer release that is at least 7 days old; nothing changed.",
      true,
    ],
    ["not-installed"]: [
      "is not installed; install it with 'maia connection install'.",
      false,
    ],
    ["not-on-node-path"]: [
      "cannot be installed: the Node's PATH holds no per-user bin folder (~/.local/bin or ~/.npm-global/bin).",
      false,
    ],
    ["npm-missing"]: ["cannot be installed: the Node finds no npm.", false],
  };

const write = (
  context: CommandContext,
  output: { readonly command: string; readonly result: unknown },
  text: string,
) => {
  context.io.stdout(
    context.json ? jsonLine({ ok: true, result: output }) : text,
  );
};

const planText = ({ executor, plan }: Ready): string =>
  [
    `${executor}: ${plan.from === undefined ? "install" : `update ${plan.from} ->`} ${plan.version}, released ${plan.publishedAt.slice(0, 10)}, into ${plan.prefix}`,
    `  ${plan.command}`,
    "  No admin rights; Maia then approves the new binary.",
    "",
  ].join("\n");

const writeBlocked = (context: CommandContext, preview: Blocked): number => {
  const [text, done] = BLOCKED[preview.reason];
  const hint = preview.hint === undefined ? "" : `  ${preview.hint}\n`;
  write(
    context,
    { command: preview.method, result: preview },
    `${preview.executor} ${text}\n${hint}`,
  );
  return done ? 0 : EXIT_CANCELLED;
};

const writeConfirmed = (
  context: CommandContext,
  result: Confirmed,
  preview?: Ready,
): number => {
  write(
    context,
    {
      command: result.method,
      result: { ...(preview === undefined ? {} : { preview }), result },
    },
    `${result.executor}: ${result.installed.version} at ${result.installed.binary}, approved (receipt ${result.receipt.receiptId})\n`,
  );
  return 0;
};

const writeDryRun = (
  context: CommandContext,
  kind: Kind,
  preview: Ready,
): number => {
  write(
    context,
    { command: preview.method, result: preview },
    `${planText(preview)}Confirm with: maia --json connection ${kind} ${preview.executor} --dry-run | maia connection ${kind} --confirm-stdin\n`,
  );
  return 0;
};

const readExecutor = (parsed: ParsedOptions): ConnectionExecutor => {
  const [executor] = parsed.positionals;
  if (executor !== EXECUTOR_IDS.claudeCode && executor !== EXECUTOR_IDS.codex)
    throw new CliArgumentError("The CLI must be claude-code or codex-cli.");
  return executor;
};

const preview = (context: CommandContext, kind: Kind, parsed: ParsedOptions) =>
  Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => {
      const parameters = { commandId, executor: readExecutor(parsed) };
      const { previewHarnessInstall, previewHarnessUpdate } =
        context.dependencies;
      return required<Preview>(
        kind === "install"
          ? previewHarnessInstall?.(parameters)
          : previewHarnessUpdate?.(parameters),
      );
    },
  );

/** The confirmation takes the preview's proof and digest, not its plan. */
const confirm = (context: CommandContext, kind: Kind, piped: object) =>
  Effect.flatMap(
    confirmParameters(harnessInstallConfirmParametersSchema, piped, [
      "plan",
      "state",
    ]),
    (parameters) => {
      const { confirmHarnessInstall, confirmHarnessUpdate } =
        context.dependencies;
      return required<Confirmed>(
        kind === "install"
          ? confirmHarnessInstall?.(parameters)
          : confirmHarnessUpdate?.(parameters),
      );
    },
  );

/** Shows the plan and asks a person, unless `--yes` already did; false on no. */
const approvedByPerson = (
  context: CommandContext,
  requested: ReturnType<typeof requestedTwoPhaseMode>,
  plan: Ready,
) =>
  Effect.gen(function* () {
    const mode = requested ?? promptOrRefuse(context);
    if (!context.json) context.io.stdout(planText(plan));
    if (mode !== "prompt" || (yield* askToConfirm(context, "Go ahead?")))
      return true;
    context.io.stderr("Cancelled; nothing changed.\n");
    return false;
  });

const readRequest = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id"]),
    new Set(TWO_PHASE_FLAGS),
  );
  const requested = requestedTwoPhaseMode(parsed.flags);
  requirePositionals(parsed.positionals, requested === "confirm-stdin" ? 0 : 1);
  return { parsed, requested };
};

/**
 * `maia connection install|update <claude-code|codex-cli>`: the Node plans
 * the vendor's npm package at the newest release at least 7 days old, a
 * person confirms (or `--yes`), then the Node installs it for this user,
 * approves the new binary and records one receipt. `--dry-run` prints the
 * plan and `--confirm-stdin` confirms one piped back.
 */
const runChange =
  (kind: Kind) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    Effect.gen(function* () {
      const { parsed, requested } = readRequest(tokens);
      if (requested === "confirm-stdin")
        return writeConfirmed(
          context,
          yield* confirm(context, kind, yield* readPipedPreview(context)),
        );
      const plan = yield* preview(context, kind, parsed);
      if (plan.state === "blocked") return writeBlocked(context, plan);
      if (requested === "dry-run") return writeDryRun(context, kind, plan);
      if (!(yield* approvedByPerson(context, requested, plan)))
        return EXIT_CANCELLED;
      return writeConfirmed(context, yield* confirm(context, kind, plan), plan);
    }).pipe(Effect.catch(reportSetupFailure(context)));

export const runConnectionInstall = runChange("install");
export const runConnectionUpdate = runChange("update");
