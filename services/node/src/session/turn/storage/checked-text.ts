import {
  parseSessionCommandLine,
  SESSION_COMMAND_REFUSED_ERROR_CODE,
  sessionCommandLine,
  type TurnSendParameters,
} from "@maiaos/protocol";

import {
  declaredCommands,
  refusedCommandMessage,
} from "../../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

declare const checkedTurnText: unique symbol;

/**
 * Turn text the declared-command guard passed (D-327, D-340). `checkTurnText`
 * builds it, and `confirmedCommandText` for a command line a person confirmed
 * through `session.command.*`. Every path that queues a turn takes it, so a
 * new path that passes a plain string does not compile: run its text through
 * `checkTurnText` first.
 */
export type CheckedTurnText = string & { readonly [checkedTurnText]: true };

/** `turn.send` parameters whose text passed the guard. */
export type CheckedTurnSendParameters = Omit<TurnSendParameters, "input"> & {
  readonly input: Omit<TurnSendParameters["input"], "text"> & {
    readonly text: CheckedTurnText;
  };
};

type CommandTables = Parameters<typeof declaredCommands>[0];

/**
 * The text as turn text, or the refusal when its first word is a command the
 * executor declares in any class, at any harness version (D-327): a turn, a
 * steer or a Run ledger brief never carries a command, so no caller runs a
 * refused command, or a mutating one without a person's confirmation, around
 * `session.command.*`. A slash word in no table, such as `/tmp`, stays text,
 * and so does any text for a Session without an executor or a Node without
 * command tables.
 */
export const checkTurnText = (
  executors: CommandTables | undefined,
  executorKind: string | undefined,
  text: string,
): CheckedTurnText | NodeRuntimeError => {
  const line = parseSessionCommandLine(text);
  const found =
    line === undefined || executors === undefined || executorKind === undefined
      ? undefined
      : declaredCommands(executors, executorKind)?.commands.find(
          ({ name }) => name === line.name,
        );
  if (found === undefined) return text as CheckedTurnText;
  return makeNodeRuntimeError(
    SESSION_COMMAND_REFUSED_ERROR_CODE,
    found.class === "refused"
      ? refusedCommandMessage(found)
      : `/${found.name} is a command of the ${executorKind ?? ""} executor: run it as a Session command, not as a message.`,
  );
};

/** Whether `text` names a command the executor declares: a turn holds one through its confirmation alone. */
export const isDeclaredCommandLine = (
  executors: CommandTables | undefined,
  executorKind: string | undefined,
  text: string,
): boolean => typeof checkTurnText(executors, executorKind, text) !== "string";

/** The line a command a person confirmed through `session.command.*` sends as its turn. */
export const confirmedCommandText = (
  name: string,
  arguments_?: string,
): CheckedTurnText => sessionCommandLine(name, arguments_) as CheckedTurnText;
