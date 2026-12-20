import { connectionLoginCompleteParametersSchema } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  parseOptions,
  readExpectedRevision,
  recoverStdin,
  requirePositionals,
} from "../../command-line/index.js";
import type { CliNodeResult } from "../../local-node/index.js";
import { invalidInput, invoke, leaf } from "../node-call/index.js";

/** `--login`, which a completion needs. */
const requiredLogin = (value: string | undefined): string => {
  if (value === undefined)
    throw new CliArgumentError("Option '--login' is required.");
  return value;
};

/** A sign-in ID as `login start` prints it; the refusal never repeats the value, which may be the code by mistake. */
const readLoginId = (value: string) => {
  if (!value.startsWith("login_") || value.includes("#"))
    throw new CliArgumentError(
      "'--login' takes the sign-in ID 'login start' printed, which begins with 'login_'.",
    );
  return value;
};

/**
 * Finishing a pasted-code sign-in: the sign-in and the revision its start
 * gave. The code itself comes on standard input alone (`--code-stdin`); no
 * option takes it, so it never sits in the shell history or the process list.
 */
const readConnectionLoginComplete = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--login"]),
    new Set(["--code-stdin"]),
  );
  requirePositionals(parsed.positionals, 1);
  if (!parsed.flags.has("--code-stdin"))
    throw new CliArgumentError(
      "Give the code on standard input with '--code-stdin'.",
    );
  return {
    commandId: parsed.options.get("--command-id"),
    connectionId: parsed.positionals[0] ?? "",
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    loginId: readLoginId(requiredLogin(parsed.options.get("--login"))),
  };
};

const NO_CODE =
  "Give the one-time code the sign-in page shows on standard input: one word, at most 4096 characters, with its '#' part.";

/** At a terminal, a hidden prompt, so the screen never shows the code; else standard input to its end. */
const typedOrPiped = ({ io }: CommandContext) => {
  if (io.stdinIsTerminal === true)
    return io.interactive === true && io.prompt !== undefined
      ? Effect.map(
          io.prompt("Code from the sign-in page (input is hidden): ", {
            secret: true,
          }),
          (answer) => answer ?? "",
        )
      : Effect.fail(
          new CliArgumentError(
            "No hidden prompt is possible here and standard input is a terminal; pipe the code in.",
          ),
        );
  return io.stdin === undefined
    ? Effect.fail(new CliArgumentError("Standard input is unavailable."))
    : recoverStdin(
        io.stdin({ label: "sign-in code", maxBytes: 8 * 1024, maxChunks: 8 }),
        () => new CliArgumentError(NO_CODE),
      );
};

/** The one-time code, trimmed; a refusal never repeats it. */
const readLoginCode = (context: CommandContext) =>
  typedOrPiped(context).pipe(
    Effect.map((text) => text.trim()),
    Effect.filterOrFail(
      (code) => /^\S{1,4096}$/u.test(code),
      () => new CliArgumentError(NO_CODE),
    ),
  );

/** A real code and its parts are far longer; a shorter value is not secret and would match ordinary words in the Node's message. */
const SHORTEST_QUOTED = 8;

const asPattern = (text: string) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

/** The code and each `#` part of it a Node's message may quote, replaced in one pass, longest first, so a replacement is never matched again. */
const scrubCode =
  (code: string) =>
  <TValue>(response: CliNodeResult<TValue>): CliNodeResult<TValue> => {
    if (response.ok) return response;
    const parts = [code, ...code.split("#")]
      .filter((part) => part.length >= SHORTEST_QUOTED)
      .sort((left, right) => right.length - left.length);
    const message = (
      parts.length === 0
        ? response.error.message
        : response.error.message.replaceAll(
            new RegExp(parts.map(asPattern).join("|"), "gu"),
            "[code]",
          )
    ).slice(0, 1024);
    return { ...response, error: { ...response.error, message } };
  };

const RETRY_WITH = (commandId: string) =>
  `Run the same command again with '--command-id ${commandId}' and paste the same code; the Node answers with the first result.`;

/**
 * `maia connection login complete <connection> --code-stdin`: hands the
 * one-time code to the sign-in `login start --pasted-code` left waiting. The
 * code comes on standard input alone and goes into the request body alone;
 * no output, error or log repeats it. A retry after an unknown outcome
 * passes the same `--command-id` and the same code.
 */
export const runConnectionLoginComplete = leaf((tokens, context) =>
  Effect.try({
    catch: invalidInput,
    try: () => readConnectionLoginComplete(tokens),
  }).pipe(
    Effect.flatMap((input) =>
      Effect.flatMap(readLoginCode(context), (authorizationCode) => {
        const complete = context.dependencies.completeConnectionLogin;
        return invoke(
          {
            input: () => ({ ...input, authorizationCode }),
            ...(complete === undefined
              ? {}
              : {
                  operation: (parameters: Parameters<typeof complete>[0]) =>
                    Effect.map(
                      complete(parameters),
                      scrubCode(authorizationCode),
                    ),
                }),
            parameters: connectionLoginCompleteParametersSchema,
            retry: RETRY_WITH,
          },
          context,
        );
      }),
    ),
  ),
);
