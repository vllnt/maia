import {
  type ConnectionGatewayCreateParameters,
  connectionGatewayCreateParametersSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  missingArgument,
  parseOptions,
  recoverStdin,
  requirePositionals,
  writeSuccess,
} from "../command-line/index.js";
import {
  callNode,
  ConnectionNodeError,
  formatConnectionResult,
  redactConnectionResult,
} from "../connection/index.js";
import { newCliIdentifier } from "../local-node/index.js";

type GatewayLoginInput = {
  /** The Node environment variable that holds the key, instead of standard input. */
  readonly apiKeyEnv?: string;
  readonly baseUrl: string;
  /** A retry passes the first run's id so the Node replays it and finishes. */
  readonly commandId?: string;
  readonly maxConcurrentSessions?: number;
  readonly name: string;
};

const readSessionLimit = (value: string | undefined) => {
  if (value === undefined) return {};
  if (!/^(?:[1-9]|[1-5][0-9]|6[0-4])$/u.test(value))
    throw new CliArgumentError(
      "Option '--max-sessions' must be an integer from 1 to 64.",
    );
  return { maxConcurrentSessions: Number(value) };
};

const GATEWAY_VALUE_OPTIONS = new Set([
  "--api-key-env",
  "--base-url",
  "--command-id",
  "--max-sessions",
  "--name",
]);

/** The key source: standard input or a named variable, never both and never neither. */
const requireOneKeySource = (stdin: boolean, apiKeyEnvironment?: string) => {
  if (!stdin && apiKeyEnvironment === undefined) throw missingArgument();
  if (stdin && apiKeyEnvironment !== undefined)
    throw new CliArgumentError(
      "Give the key with '--api-key-stdin' or '--api-key-env', not both.",
    );
};

/** Maia adds the path each executor needs, so the base URL carries none. */
const requireNoVersionPath = (baseUrl: string) => {
  if (/\/v1\/?$/u.test(baseUrl))
    throw new CliArgumentError(
      "Leave '/v1' out of '--base-url'; Maia adds it for each request.",
    );
};

/**
 * `maia login gateway`: the key arrives on standard input, never as an
 * argument, so it stays out of the shell history and the process list. Or it
 * stays where it lives: `--api-key-env` names the Node's environment variable
 * that holds it, and Maia reads that variable at launch.
 */
export const readGatewayLogin = (
  tokens: readonly string[],
): GatewayLoginInput => {
  const parsed = parseOptions(
    tokens,
    GATEWAY_VALUE_OPTIONS,
    new Set(["--api-key-stdin"]),
  );
  requirePositionals(parsed.positionals, 1);
  const apiKeyEnvironment = parsed.options.get("--api-key-env");
  const commandId = parsed.options.get("--command-id");
  const name = parsed.options.get("--name");
  const baseUrl = parsed.options.get("--base-url");
  if (parsed.positionals[0] !== "gateway" || name === undefined)
    throw missingArgument();
  if (baseUrl === undefined) throw missingArgument();
  requireOneKeySource(parsed.flags.has("--api-key-stdin"), apiKeyEnvironment);
  requireNoVersionPath(baseUrl);
  return {
    ...(apiKeyEnvironment === undefined
      ? {}
      : { apiKeyEnv: apiKeyEnvironment }),
    baseUrl,
    ...(commandId === undefined ? {} : { commandId }),
    name,
    ...readSessionLimit(parsed.options.get("--max-sessions")),
  };
};

const INVALID_GATEWAY =
  "Invalid gateway: '--base-url' must be https, or http to a loopback host, without credentials, query, fragment, trailing slash or '/v1'; '--name' uses lower-case letters, digits and dashes; the key is one line of 8 to 4096 printable characters, or '--api-key-env' names MAIA_GATEWAY_API_KEY or a MAIA_GATEWAY_API_KEY_<SUFFIX> variable.";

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

/** The key from standard input, or nothing when the Node's environment holds it. */
const keySource = (
  input: GatewayLoginInput,
  context: CommandContext,
): Effect.Effect<{ readonly apiKey?: string }, CliArgumentError> =>
  input.apiKeyEnv === undefined
    ? readKey(context).pipe(Effect.map((key) => ({ apiKey: key.trim() })))
    : Effect.succeed({});

/** The whole request, checked here so a refusal names the rules, never the key. */
const gatewayParameters = (
  input: GatewayLoginInput,
  key: { readonly apiKey?: string },
) =>
  (input.commandId === undefined
    ? newCliIdentifier("command")
    : Effect.succeed(input.commandId)
  ).pipe(
    Effect.flatMap((commandId) => {
      const parameters = connectionGatewayCreateParametersSchema.safeParse({
        ...input,
        ...key,
        commandId,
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

/**
 * A key that failed to store names the command id, so running the same
 * command with it finishes the gateway instead of refusing the name.
 */
const withRetryHint = (error: unknown, commandId: string) =>
  error instanceof ConnectionNodeError && error.error.code === "storage_failed"
    ? new ConnectionNodeError({
        ...error.error,
        message: `${error.error.message} Retry: the same command with --command-id ${commandId}.`,
      })
    : error;

const createGateway = (
  context: CommandContext,
  parameters: ConnectionGatewayCreateParameters,
) =>
  callNode(context.dependencies.createGatewayConnection, (create) =>
    create(parameters),
  ).pipe(
    Effect.mapError((error) => withRetryHint(error, parameters.commandId)),
  );

/** Stores a gateway Connection: its base URL in the Node, its key in Node custody or by environment reference. */
export const gatewayLogin = (
  tokens: readonly string[],
  context: CommandContext,
) =>
  readInput(tokens).pipe(
    Effect.flatMap((input) =>
      keySource(input, context).pipe(
        Effect.flatMap((key) => gatewayParameters(input, key)),
      ),
    ),
    Effect.flatMap((parameters) => createGateway(context, parameters)),
    Effect.map((result) => {
      if (result.keyCustody === "kept" && !context.json)
        context.io.stderr(
          "The gateway already had a key; it keeps that key and ignored the one on stdin.\n",
        );
      writeSuccess(
        { command: result.method, result: redactConnectionResult(result) },
        context,
        formatConnectionResult,
      );
      return 0;
    }),
  );
