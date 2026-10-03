import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  requireNoArguments,
  writeSuccess,
} from "../command-line/index.js";

import { completionScript, isCompletionShell } from "./completion.js";

/** The protocol version this CLI speaks: the SDK's MAIA_PROTOCOL_VERSION, kept off the startup path. */
export const CLI_PROTOCOL_VERSION = "maia.protocol/v1alpha1";

declare const MAIA_CLI_COMMIT: string | undefined;

/** The source commit a release build embeds; development builds have none. */
const buildCommit = (): string | undefined =>
  typeof MAIA_CLI_COMMIT === "string" && /^[0-9a-f]{40}$/u.test(MAIA_CLI_COMMIT)
    ? MAIA_CLI_COMMIT
    : undefined;

export type CliVersionResult = {
  readonly command: "version";
  readonly commit?: string;
  readonly name: "maia";
  readonly protocol: string;
  readonly version: string;
};

/** `maia version` and `maia --version`: the version alone in text, more in JSON. */
export const runVersion = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.sync(() => {
    requireNoArguments(tokens, "Version");
    const commit = buildCommit();
    const result: CliVersionResult = {
      command: "version",
      ...(commit === undefined ? {} : { commit }),
      name: "maia",
      protocol: CLI_PROTOCOL_VERSION,
      version: context.version,
    };
    writeSuccess(result, context, () => `${context.version}\n`);
    return 0;
  });

/** Help runs before dispatch; this leaf describes `maia help` and never runs. */
export const runHelp = (): CommandEffect =>
  Effect.die(new Error("Help runs before dispatch."));

/** `maia completion <bash|zsh|fish>`: a static script generated from the tree. */
export const runCompletion = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.sync(() => {
    const [shell, ...rest] = tokens;
    if (rest.length > 0 || !isCompletionShell(shell))
      throw new CliArgumentError("Name one shell: bash, zsh or fish.");
    if (context.json)
      throw new CliArgumentError(
        "Completion prints a shell script; omit '--json'.",
      );
    context.io.stdout(completionScript(shell));
    return 0;
  });

const agentArguments = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  if (context.json)
    return Effect.fail(
      new CliArgumentError(
        "Global '--json' is not supported by maia agent; use '--json-events' with print mode.",
      ),
    );
  const operation = context.dependencies.runAgent;
  if (operation === undefined)
    return Effect.fail(
      new CliArgumentError("The Maia agent harness is unavailable."),
    );
  return Effect.orDie(operation(tokens, context.io));
};

/** `maia agent …` hands its arguments to Maia's coding agent unchanged. */
export const runAgent = agentArguments;

/** `maia agent extension digest <path>`. */
export const runAgentExtensionDigest = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => agentArguments(["extension", "digest", ...tokens], context);
