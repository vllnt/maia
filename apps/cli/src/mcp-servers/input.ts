import { type McpServerChange, mcpServerSpecSchema } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  readExpectedRevision,
  requirePositionals,
} from "../command-line/input/index.js";
import { TWO_PHASE_FLAGS } from "../command-line/two-phase/index.js";
import { commandIdentifier } from "../local-node/index.js";

/** The options each action takes; `splitServerArguments` takes `--arg` out first. */
export const MCP_SERVER_OPTIONS = {
  add: {
    allowed: new Set(["--command", "--command-id", "--url"]),
    allowedFlags: new Set(TWO_PHASE_FLAGS),
    repeatable: new Set<string>(),
  },
  list: {
    allowed: new Set<string>(),
    allowedFlags: new Set<string>(),
    repeatable: new Set<string>(),
  },
  remove: {
    allowed: new Set(["--command-id", "--expected-revision"]),
    allowedFlags: new Set(TWO_PHASE_FLAGS),
    repeatable: new Set<string>(),
  },
} satisfies Record<string, OptionSpec>;

const INVALID_SERVER =
  "The MCP server is invalid: check its name (a-z, 0-9, _ and -, starting with a letter, at most 32, never starting with 'maia'), '--command' (an absolute path) with each '--arg', or '--url' (https, or http on a loopback host, with no credentials, query or fragment).";

/**
 * Takes each `--arg <value>` or `--arg=<value>` out of `tokens`, in order.
 * The value is the next token whatever it holds, so an argument may start
 * with `-` or hold a comma.
 */
export const splitServerArguments = (
  tokens: readonly string[],
): { readonly args: readonly string[]; readonly rest: readonly string[] } => {
  const [token, ...tail] = tokens;
  if (token === undefined) return { args: [], rest: [] };
  if (token === "--arg") {
    const [value, ...after] = tail;
    if (value === undefined)
      throw new CliArgumentError("Option '--arg' requires a value.");
    const next = splitServerArguments(after);
    return { args: [value, ...next.args], rest: next.rest };
  }
  const next = splitServerArguments(tail);
  return token.startsWith("--arg=")
    ? { args: [token.slice(6), ...next.args], rest: next.rest }
    : { args: next.args, rest: [token, ...next.rest] };
};

/** One `--command` with its arguments, or one `--url`; never both. */
const transportOf = (parsed: ParsedOptions, arguments_: readonly string[]) => {
  const command = parsed.options.get("--command");
  const url = parsed.options.get("--url");
  if ((command === undefined) === (url === undefined))
    throw new CliArgumentError("Give exactly one of '--command' or '--url'.");
  if (url === undefined) return { args: arguments_, command, kind: "stdio" };
  if (arguments_.length > 0)
    throw new CliArgumentError("Option '--arg' goes with '--command'.");
  return { kind: "http", url };
};

const withCommandId = (parsed: ParsedOptions, change: McpServerChange) =>
  Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({ change, commandId }),
  );

/** `add <name> (--command <path> [--arg <a>]... | --url <url>)`, with the `--arg`s already split out. */
export const readAddChange = (
  parsed: ParsedOptions,
  arguments_: readonly string[],
) => {
  requirePositionals(parsed.positionals, 1);
  const server = mcpServerSpecSchema.safeParse({
    name: parsed.positionals[0],
    transport: transportOf(parsed, arguments_),
  });
  if (!server.success) throw new CliArgumentError(INVALID_SERVER);
  return withCommandId(parsed, { kind: "add", server: server.data });
};

/** `remove <name> --expected-revision <revision>`. */
export const readRemoveChange = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  return withCommandId(parsed, {
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    kind: "remove",
    name: parsed.positionals[0] ?? "",
  });
};
