import {
  reachConfirmParametersSchema,
  type ReachPreviewParameters,
  type ReachPreviewResult,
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

import type { ReachCliDependencies } from "./client.js";
import {
  formatReachResult,
  type ReachResult,
  transportWarning,
} from "./output.js";

/** What the reach leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: ReachCliDependencies;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<ReachResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatReachResult,
    });

/** `maia node reach show`. */
export const runReachShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
    const { showReach } = context.dependencies;
    if (showReach === undefined)
      return yield* Effect.die(new Error("Missing reach client."));
    return write(context)(yield* showReach());
  });

const CHANGE_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const BIND = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/u;

/** The address and port; the Node refuses an address that is not private and a port below 1024. */
const readBind = (value: string | undefined) => {
  const [, address, port] = BIND.exec(value ?? "") ?? [];
  if (address === undefined || port === undefined)
    throw new CliArgumentError(
      "Reach takes <address:port>, a private IPv4 address and a port, such as 100.64.0.7:7788.",
    );
  return { address, port: Number(port) };
};

/** Preview-side fields a confirmation omits: the Node's transport note, a warning for the person. */
const PREVIEW_ONLY = ["transport"];

type ConfirmReach = ReachCliDependencies["confirmReach"];
type PreviewReach = ReachCliDependencies["previewReach"];

/**
 * A preview confirms through the leaf of its own action: `disable` cannot
 * confirm a listener. `announce` runs first, then the confirmation goes to
 * the Node.
 */
const confirmOwnAction =
  (
    enable: boolean,
    confirmReach: ConfirmReach,
    announce?: (preview: object) => void,
  ) =>
  (preview: object) =>
    Effect.flatMap(
      confirmParameters(reachConfirmParametersSchema, preview, PREVIEW_ONLY),
      (parameters) => {
        if ((parameters.change.bind !== undefined) !== enable)
          return Effect.fail(
            new CliArgumentError(
              `The piped preview is ${enable ? "a disable" : "an enable"} change; confirm it with 'maia node reach ${enable ? "disable" : "enable"} --confirm-stdin'.`,
            ),
          );
        announce?.(preview);
        return confirmReach(parameters);
      },
    );

/** `--confirm-stdin` and `--yes` confirm a preview nobody reads in this run, so the warning it carries goes to stderr first. */
const warnOfPiped =
  ({ io }: OutputContext) =>
  (preview: object) => {
    const warning = transportWarning(Reflect.get(preview, "transport"));
    if (warning !== undefined) io.stderr(`Warning: ${warning}\n`);
  };

const previewChange = (
  parsed: ParsedOptions,
  enable: boolean,
  previewReach: PreviewReach,
) =>
  Effect.flatMap(
    Effect.map(
      commandIdentifier(parsed.options.get("--command-id")),
      (commandId): ReachPreviewParameters => ({
        change: enable ? { bind: readBind(parsed.positionals[0]) } : {},
        commandId,
      }),
    ),
    previewReach,
  );

const promptFor = (enable: boolean) => ({
  describe: (preview: ReachPreviewResult) =>
    formatReachResult({ command: preview.method, result: preview }),
  question: enable
    ? "Listen on this address, behind the operator credential?"
    : "Stop listening beyond loopback?",
});

const runChange = (
  tokens: readonly string[],
  context: CommandContext,
  enable: boolean,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, CHANGE_OPTIONS);
    const mode = readTwoPhaseMode(parsed.flags, context);
    requirePositionals(
      parsed.positionals,
      enable && mode !== "confirm-stdin" ? 1 : 0,
    );
    const { confirmReach, previewReach } = context.dependencies;
    if (confirmReach === undefined || previewReach === undefined)
      return yield* new CliArgumentError("Reach changes are unavailable.");
    return yield* runTwoPhase({
      confirm: confirmOwnAction(
        enable,
        confirmReach,
        mode === "prompt" ? undefined : warnOfPiped(context),
      ),
      context,
      mode,
      preview: () => previewChange(parsed, enable, previewReach),
      prompt: promptFor(enable),
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });

/** `maia node reach enable <address:port>`. */
export const runReachEnable = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runChange(tokens, context, true);

/** `maia node reach disable`. */
export const runReachDisable = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runChange(tokens, context, false);
