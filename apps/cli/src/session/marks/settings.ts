import type { LocalNodeCallResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  cell,
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  readEffort,
  readExpectedRevision,
  requirePositionals,
} from "../../command-line/input/index.js";
import { type CliNodeCall, commandIdentifier } from "../../local-node/index.js";

/** What this command needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

const readSettings = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--effort", "--expected-revision", "--model"]),
  );
  requirePositionals(parsed.positionals, 1);
  const effort = readEffort(parsed.options.get("--effort"));
  const model = parsed.options.get("--model");
  if (effort === undefined && model === undefined)
    throw new CliArgumentError("Name '--model', '--effort' or both.");
  return {
    commandId: parsed.options.get("--command-id"),
    ...(effort === undefined ? {} : { effort }),
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    ...(model === undefined ? {} : { model }),
    sessionId: parsed.positionals[0] ?? "",
  };
};

const presenter = {
  toResult: ({
    delivery,
    receipt,
    session,
  }: LocalNodeCallResult<"session.settings.set">) => ({
    command: "session.settings.set",
    result: {
      delivery,
      effort: session.executor?.effort ?? "",
      executor: session.executor?.kind ?? "",
      model: session.executor?.model ?? "",
      receipt,
      revision: session.revision,
      sessionId: session.id,
    },
  }),
  toText: ({
    result,
  }: {
    readonly result: {
      readonly effort: string;
      readonly executor: string;
      readonly model: string;
      readonly revision: string;
      readonly sessionId: string;
    };
  }) =>
    `${result.sessionId}\t${result.executor}\tmodel ${cell(result.model)}\teffort ${cell(result.effort)}\trevision ${result.revision}\n`,
};

/**
 * `maia session set <session-id> [--model <id>] [--effort <level>]
 * --expected-revision <revision>`: the model, the effort or both that a
 * running Claude Code or Codex Session's next turn takes, with a receipt.
 */
export const runSessionSettings = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const { commandId, ...settings } = readSettings(tokens);
  const { call } = context.dependencies;
  if (call === undefined)
    return Effect.die(new Error("Missing the typed Node call."));
  return Effect.flatMap(commandIdentifier(commandId), (exactCommandId) =>
    Effect.map(
      call("session.settings.set", { ...settings, commandId: exactCommandId }),
      (result) => writeNodeResult(result, context, presenter),
    ),
  );
};
