import type { RoutineTransitionParameters } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CommandContext,
  type ParsedOptions,
  readOptionalRevision,
  writeNodeResult,
} from "../../command-line/index.js";
import {
  changeAtRevision,
  type CliNodeEffect,
  type CliNodeResult,
} from "../../local-node/index.js";
import { formatRoutineResult, type RoutineResult } from "../output/index.js";

export const write = (
  result: CliNodeResult<RoutineResult>,
  context: CommandContext,
): number =>
  writeNodeResult(result, context, {
    toResult: (value) => ({ command: value.method, result: value }),
    toText: formatRoutineResult,
  });

export const missing = () => Effect.die(new Error("Missing routine client."));

/**
 * Sends `change` at the revision the command line names, or else at the one
 * `routine show` reads now, which replaces the stand-in of an input that names
 * none. A caller gives the `verb` when `routine <verb> <routine-id>` is the
 * whole command: the message after a moved revision then names it.
 */
export const atRevision =
  <TInput extends RoutineTransitionParameters, TValue>(
    change: (input: TInput) => CliNodeEffect<TValue>,
    { dependencies: { showRoutine } }: CommandContext,
    { options }: ParsedOptions,
  ) =>
  (input: TInput, verb?: string): CliNodeEffect<TValue> =>
    changeAtRevision(readOptionalRevision(options), {
      change: (expectedRevision) => change({ ...input, expectedRevision }),
      read: () => showRoutine?.({ routineId: input.routineId }) ?? missing(),
      ...(verb === undefined
        ? {}
        : { retry: `routine ${verb} ${input.routineId}` }),
      revisionOf: ({ routine }) => ({ ok: true, value: routine.revision }),
    });
