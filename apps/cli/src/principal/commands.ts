import {
  principalConfirmParametersSchema,
  type PrincipalPreviewParameters,
  type PrincipalPreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptions,
  parseOptionsWith,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import type { CliNodeResult } from "../local-node/index.js";
import { commandIdentifier } from "../local-node/index.js";

import type { PrincipalCliDependencies } from "./client.js";
import {
  type CliPrincipalResult,
  formatPrincipalResult,
  type PrincipalResult,
} from "./output.js";

/** What the principal leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: PrincipalCliDependencies;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<PrincipalResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value): CliPrincipalResult => ({
        command: value.method,
        result: value,
      }),
      toText: formatPrincipalResult,
    });

const missingClient = () =>
  new CliArgumentError(
    "Principals are unavailable: the CLI has no Node client.",
  );

/** `maia principal list`. */
export const runPrincipalList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
    const { showPrincipals } = context.dependencies;
    if (showPrincipals === undefined) return yield* missingClient();
    return write(context)(yield* showPrincipals());
  });

const ADD_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--role"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const REVOKE_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const ROLES = ["operator", "reader"] as const;

const readRole = (value: string | undefined) => {
  const role = ROLES.find((candidate) => candidate === value);
  if (role === undefined)
    throw new CliArgumentError("A bot takes --role operator or --role reader.");
  return role;
};

type Change = PrincipalPreviewParameters["change"];

/** The change this run previews: the name and role of a new bot, or the principal a revocation ends. */
const readChange = (parsed: ParsedOptions, kind: Change["kind"]): Change => {
  requirePositionals(parsed.positionals, 1);
  const [subject = ""] = parsed.positionals;
  return kind === "create"
    ? { kind, name: subject, role: readRole(parsed.options.get("--role")) }
    : { kind, principalId: subject };
};

/** A piped preview carries its own change, so no argument may name another. */
const requirePipedPreviewAlone = (parsed: ParsedOptions): void => {
  requirePositionals(parsed.positionals, 0);
  if (parsed.options.has("--role"))
    throw new CliArgumentError(
      "The piped preview carries the role: drop '--role'.",
    );
};

type ConfirmPrincipal = PrincipalCliDependencies["confirmPrincipal"];
type PreviewPrincipal = PrincipalCliDependencies["previewPrincipal"];

/** A preview confirms through the leaf of its own change: `revoke` cannot add a bot. */
const confirmOwnChange =
  (kind: Change["kind"], confirmPrincipal: ConfirmPrincipal) =>
  (preview: object) =>
    Effect.flatMap(
      confirmParameters(principalConfirmParametersSchema, preview),
      (parameters) =>
        parameters.change.kind === kind
          ? confirmPrincipal(parameters)
          : Effect.fail(
              new CliArgumentError(
                `The piped preview is ${kind === "create" ? "a revocation" : "a new bot"}; confirm it with 'maia principal ${kind === "create" ? "revoke" : "add bot"} --confirm-stdin'.`,
              ),
            ),
    );

const previewChange = (
  parsed: ParsedOptions,
  kind: Change["kind"],
  previewPrincipal: PreviewPrincipal,
) =>
  Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      previewPrincipal({ change: readChange(parsed, kind), commandId }),
  );

const promptFor = (kind: Change["kind"]) => ({
  describe: (preview: PrincipalPreviewResult) =>
    formatPrincipalResult({ command: preview.method, result: preview }),
  question:
    kind === "create"
      ? "Add this bot, and show its token here once?"
      : "Revoke this principal, so its token stops working?",
});

const runChange = (
  tokens: readonly string[],
  context: CommandContext,
  kind: Change["kind"],
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(
      tokens,
      kind === "create" ? ADD_OPTIONS : REVOKE_OPTIONS,
    );
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "confirm-stdin") requirePipedPreviewAlone(parsed);
    else readChange(parsed, kind);
    const { confirmPrincipal, previewPrincipal } = context.dependencies;
    if (confirmPrincipal === undefined || previewPrincipal === undefined)
      return yield* missingClient();
    return yield* runTwoPhase({
      confirm: confirmOwnChange(kind, confirmPrincipal),
      context,
      mode,
      preview: () => previewChange(parsed, kind, previewPrincipal),
      prompt: promptFor(kind),
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });

/** `maia principal add bot <name> --role <operator|reader>`. */
export const runPrincipalAdd = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runChange(tokens, context, "create");

/** `maia principal revoke <principal-id>`. */
export const runPrincipalRevoke = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runChange(tokens, context, "revoke");
