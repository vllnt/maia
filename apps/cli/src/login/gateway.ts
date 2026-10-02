import { connectionGatewayCreateParametersSchema } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  parseOptions,
  recoverStdin,
  requirePositionals,
  writeSuccess,
} from "../command-line/index.js";
import { callNode, redactConnectionResult } from "../connection/index.js";
import { newCliIdentifier } from "../local-node/index.js";

export const GATEWAY_LOGIN_USAGE =
  "maia login gateway --name <name> --base-url <url> --api-key-stdin [--max-sessions <1..16>]";

type GatewayLoginInput = {
  readonly baseUrl: string;
  readonly maxConcurrentSessions?: number;
  readonly name: string;
};

const readSessionLimit = (value: string | undefined) => {
  if (value === undefined) return {};
  if (!/^(?:[1-9]|1[0-6])$/u.test(value))
    throw new CliArgumentError(
      "Option '--max-sessions' must be an integer from 1 to 16.",
    );
  return { maxConcurrentSessions: Number(value) };
};

/**
 * `maia login gateway`: the key comes on standard input, never as an
 * argument, so it stays out of the shell history and the process list.
 */
export const readGatewayLogin = (
  tokens: readonly string[],
): GatewayLoginInput => {
  const parsed = parseOptions(
    tokens,
    new Set(["--base-url", "--max-sessions", "--name"]),
    new Set(["--api-key-stdin"]),
  );
  requirePositionals(parsed.positionals, 1, GATEWAY_LOGIN_USAGE);
  const name = parsed.options.get("--name");
  const baseUrl = parsed.options.get("--base-url");
  if (
    parsed.positionals[0] !== "gateway" ||
    name === undefined ||
    baseUrl === undefined ||
    !parsed.flags.has("--api-key-stdin")
  )
    throw new CliArgumentError(`Usage: ${GATEWAY_LOGIN_USAGE}`);
  return {
    baseUrl,
    name,
    ...readSessionLimit(parsed.options.get("--max-sessions")),
  };
};

const INVALID_GATEWAY =
  "Invalid gateway: '--base-url' must be https, or http to a loopback host, without credentials, query, fragment or trailing slash; '--name' uses lower-case letters, digits and dashes; the key is one line of 8 to 4096 printable characters.";

const readKey = (context: CommandContext) => {
  const stdin = context.io.stdin;
  return stdin === undefined
    ? Effect.fail(new CliArgumentError("Standard input is unavailable."))
    : recoverStdin(
        stdin({ label: "API key", maxBytes: 8 * 1024, maxChunks: 8 }),
        () =>
          new CliArgumentError(
            "Maia could not read the key from standard input.",
          ),
      );
};

/** The whole request, checked here so a refusal names the rules, never the key. */
const gatewayParameters = (input: GatewayLoginInput, apiKey: string) =>
  newCliIdentifier("command").pipe(
    Effect.flatMap((commandId) => {
      const parameters = connectionGatewayCreateParametersSchema.safeParse({
        apiKey: apiKey.trim(),
        commandId,
        ...input,
      });
      return parameters.success
        ? Effect.succeed(parameters.data)
        : Effect.fail(new CliArgumentError(INVALID_GATEWAY));
    }),
  );

const readInput = (tokens: readonly string[]) =>
  Effect.try({
    catch: (error) =>
      error instanceof CliArgumentError
        ? error
        : new CliArgumentError("Invalid login input."),
    try: () => readGatewayLogin(tokens),
  });

/** Stores a gateway Connection: its base URL in the Node, its key in Node custody. */
export const gatewayLogin = (
  tokens: readonly string[],
  context: CommandContext,
) =>
  readInput(tokens).pipe(
    Effect.flatMap((input) =>
      readKey(context).pipe(
        Effect.flatMap((key) => gatewayParameters(input, key)),
      ),
    ),
    Effect.flatMap((parameters) =>
      callNode(context.dependencies.createGatewayConnection, (create) =>
        create(parameters),
      ),
    ),
    Effect.map((result) => {
      writeSuccess(
        { command: result.method, result: redactConnectionResult(result) },
        context.json,
        context.io,
      );
      return 0;
    }),
  );
