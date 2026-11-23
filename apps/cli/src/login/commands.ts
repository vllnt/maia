import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  LOCAL_NODE,
  parseOptions,
  reportError,
  requirePositionals,
  unknownCommand,
  writeSuccess,
} from "../command-line/index.js";
import {
  callNode,
  ConnectionNodeError,
  redactConnection,
} from "../connection/index.js";

import { listAgentProviders, signInAgentProvider } from "./agent-provider.js";
import { loginFailureMessage } from "./failure.js";
import { gatewayLogin } from "./gateway.js";
import { runLoginMenu } from "./menu.js";
import { formatLoginList } from "./output/index.js";
import {
  signInHere,
  signInThroughNode,
  writeSignedIn,
} from "./vendor-account.js";
import { readVendorLogin } from "./vendor-input.js";

/** A person at a terminal signs in here; `--json`, agents and scripts go through the Node or stdin. */
const atTerminal = (context: CommandContext): boolean =>
  context.io.interactive === true && !context.json;

const parsed = <TValue>(read: () => TValue) =>
  Effect.try({
    catch: (error) =>
      error instanceof CliArgumentError
        ? error
        : new CliArgumentError("Invalid login input."),
    try: read,
  });

/** Without a terminal, `maia login` lists worker accounts and the agent's model providers. */
const listLogins = (context: CommandContext) =>
  Effect.all([
    callNode(context.dependencies.listConnections, (list) =>
      list({ limit: 100 }),
    ),
    listAgentProviders(context),
  ]).pipe(
    Effect.map(([accounts, providers]) => {
      writeSuccess(
        {
          accounts: accounts.items.map(redactConnection),
          agentProviders: providers.filter((item) => item.stored !== undefined),
          availableProviders: providers
            .filter((item) => item.stored === undefined)
            .map((item) => item.id),
          command: "login.list",
        },
        context,
        formatLoginList,
      );
      return 0;
    }),
  );

/** Without a terminal a retry must reach the same account, so it needs the name. */
const readAgentVendorLogin = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const input = readVendorLogin(tokens);
  if (!atTerminal(context) && input.name === undefined)
    throw new CliArgumentError(
      "Pass --name: without a terminal, running the command again must reach the same account.",
    );
  return input;
};

const vendorLogin = (tokens: readonly string[], context: CommandContext) =>
  parsed(() => readAgentVendorLogin(tokens, context)).pipe(
    Effect.flatMap((input) =>
      atTerminal(context)
        ? signInHere(context, input).pipe(
            Effect.map((connection) => writeSignedIn(context, connection)),
          )
        : signInThroughNode(context, input),
    ),
  );

const readProviderLogin = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const options = parseOptions(tokens, new Set(), new Set(["--api-key-stdin"]));
  requirePositionals(options.positionals, 1);
  if (context.profile !== undefined)
    throw new CliArgumentError(
      "Model providers belong to the Maia agent, not a Node profile: run without --profile.",
    );
  return {
    keyFromStdin: options.flags.has("--api-key-stdin"),
    providerId: options.positionals[0] ?? "",
  };
};

const providerLogin = (tokens: readonly string[], context: CommandContext) =>
  parsed(() => readProviderLogin(tokens, context)).pipe(
    Effect.flatMap((input) =>
      signInAgentProvider(context, {
        ...input,
        atTerminal: atTerminal(context),
      }),
    ),
    Effect.map((provider) => {
      writeSuccess(
        { command: "login", providerId: provider.id },
        context,
        ({ providerId }) => `${providerId} stored in Maia auth.json\n`,
      );
      return 0;
    }),
  );

/** The first word that is not an option or an option's value: `--name x codex` targets codex. */
const loginTarget = (tokens: readonly string[]): string | undefined =>
  parseOptions(
    tokens,
    new Set([
      "--api-key-env",
      "--base-url",
      "--command-id",
      "--max-sessions",
      "--name",
    ]),
    new Set(["--api-key-stdin", "--device-code"]),
  ).positionals[0];

/**
 * With `--node`, that Node's worker accounts and gateways sign in there; the
 * menu, the list and model providers belong to this machine's Maia agent.
 */
const remoteLoginRefusal = (
  target: string | undefined,
  context: CommandContext,
): CliArgumentError | undefined =>
  context.node === undefined ||
  context.node === LOCAL_NODE ||
  target === "claude" ||
  target === "codex" ||
  target === "gateway"
    ? undefined
    : new CliArgumentError(
        "With --node, name the account to sign in there: maia --node <name> login <claude|codex|gateway>.",
      );

const login = (tokens: readonly string[], context: CommandContext) => {
  const target = tokens.length === 0 ? undefined : loginTarget(tokens);
  const refusal = remoteLoginRefusal(target, context);
  if (refusal !== undefined) return Effect.fail(refusal);
  if (target === undefined && tokens.length > 0)
    return Effect.fail(unknownCommand());
  if (target === undefined)
    return atTerminal(context) ? runLoginMenu(context) : listLogins(context);
  if (target === "gateway") return gatewayLogin(tokens, context);
  return target === "claude" || target === "codex"
    ? vendorLogin(tokens, context)
    : providerLogin(tokens, context);
};

const reportFailure = (error: unknown, context: CommandContext): number => {
  if (error instanceof ConnectionNodeError)
    return reportError(error.error, context);
  return reportError(
    {
      code:
        error instanceof CliArgumentError
          ? "invalid_argument"
          : "internal_error",
      message: loginFailureMessage(error),
      retryable: false,
    },
    context,
  );
};

/**
 * `maia login`, the one sign-in: worker accounts for Claude Code and Codex
 * (any number per vendor, owned by Maia Node), AI gateways any worker can
 * use, and the Maia agent's model providers through Pi (one credential per
 * provider).
 */
export const runLogin = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  login(tokens, context).pipe(
    Effect.catch((error: unknown) =>
      Effect.sync(() => reportFailure(error, context)),
    ),
  );

/** `maia login gateway`: an AI gateway any worker can use. */
export const runLoginGateway = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runLogin(["gateway", ...tokens], context);
