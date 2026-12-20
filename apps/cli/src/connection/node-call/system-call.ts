import type { ProtocolError } from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

import {
  askToConfirm,
  CliArgumentError,
  type CommandContext,
  jsonLine,
  promptOrRefuse,
  reportError,
  type requestedTwoPhaseMode,
} from "../../command-line/index.js";
import type { CliNodeEffect, CliNodeResult } from "../../local-node/index.js";

/** A Node refusal during setup, with the next step the leaf names for it. */
export class SetupNodeError extends Data.TaggedError("SetupNodeError")<{
  readonly error: ProtocolError;
  readonly hint?: string;
}> {}

/** The value of a Node operation, or its refusal as a `SetupNodeError`. */
export const required = <TValue>(
  effect: CliNodeEffect<TValue> | undefined,
  hint?: string,
): Effect.Effect<
  TValue,
  CliArgumentError | SetupNodeError,
  SecureRandom.SecureRandom
> =>
  effect === undefined
    ? Effect.fail(new CliArgumentError("Connections are unavailable."))
    : Effect.flatMap(effect, (result: CliNodeResult<TValue>) =>
        result.ok
          ? Effect.succeed(result.value)
          : Effect.fail(
              new SetupNodeError({
                error: result.error,
                ...(hint === undefined ? {} : { hint }),
              }),
            ),
      );

export const write = (
  context: CommandContext,
  output: { readonly command: string; readonly result: unknown },
  text: string,
) => {
  context.io.stdout(
    context.json ? jsonLine({ ok: true, result: output }) : text,
  );
};

/**
 * Paths name files on the Node's own machine: `--json` keeps them for a
 * local caller and marks each `pathScope: "node-local"`, so a caller on
 * another machine knows not to open them.
 */
export const nodeLocal = <TValue extends { readonly path: string }>(
  value: TValue,
) => ({
  ...value,
  pathScope: "node-local" as const,
});

/** Shows the plan text and asks a person, unless `--yes` already did; false on no. */
export const approvedByPerson = (
  context: CommandContext,
  requested: ReturnType<typeof requestedTwoPhaseMode>,
  [text, question]: readonly [string, string],
) =>
  Effect.gen(function* () {
    const mode = requested ?? promptOrRefuse(context);
    if (!context.json) context.io.stdout(text);
    if (mode !== "prompt" || (yield* askToConfirm(context, question)))
      return true;
    context.io.stderr("Cancelled; nothing changed.\n");
    return false;
  });

export const reportSetupFailure =
  (context: CommandContext) => (error: unknown) =>
    Effect.sync(() =>
      reportError(
        error instanceof SetupNodeError
          ? error.error
          : {
              code:
                error instanceof CliArgumentError
                  ? "invalid_argument"
                  : "internal_error",
              message:
                error instanceof CliArgumentError
                  ? error.message
                  : "The setup command failed.",
              retryable: false,
            },
        error instanceof SetupNodeError && error.hint !== undefined
          ? { ...context, hint: error.hint }
          : context,
      ),
    );
