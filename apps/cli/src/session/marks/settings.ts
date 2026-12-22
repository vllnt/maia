import {
  EXECUTOR_IDS,
  SESSION_EFFORT_LEVELS,
  type SessionCreateParameters,
  type SessionSettingsSetResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  cell,
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  readExpectedRevision,
  requirePositionals,
} from "../../command-line/input/index.js";
import { commandIdentifier } from "../../local-node/index.js";

import type { SessionMarks } from "./record/index.js";

/** The wire value that restores the model default. */
const defaultEffort = Option.getOrNull(Option.none());

/** What this command needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<Pick<SessionMarks, "setSessionSettings">>;
};

const EFFORT_LEVELS = SESSION_EFFORT_LEVELS[EXECUTOR_IDS.codex];

/** `--effort` passes a level through unchanged; the executor decides which it supports. */
export const readEffort = (
  value: string | undefined,
): SessionCreateParameters["effort"] => {
  if (value === undefined) return;
  const level = EFFORT_LEVELS.find((candidate) => candidate === value);
  if (level !== undefined) return level;
  throw new CliArgumentError(
    `Option '--effort' must be ${EFFORT_LEVELS.slice(0, -1).join(", ")} or ${EFFORT_LEVELS.at(-1) ?? "ultra"}.`,
  );
};

const readSettings = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--effort", "--expected-revision", "--model"]),
  );
  requirePositionals(parsed.positionals, 1);
  const requested = parsed.options.get("--effort");
  const effort =
    requested === "default" ? defaultEffort : readEffort(requested);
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
  toResult: ({ delivery, receipt, session }: SessionSettingsSetResult) => ({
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
  const { setSessionSettings } = context.dependencies;
  if (setSessionSettings === undefined)
    return Effect.die(new Error("Missing the Session settings operation."));
  return Effect.flatMap(commandIdentifier(commandId), (exactCommandId) =>
    Effect.map(
      setSessionSettings({ ...settings, commandId: exactCommandId }),
      (result) => writeNodeResult(result, context, presenter),
    ),
  );
};
