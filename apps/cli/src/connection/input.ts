import {
  CliArgumentError,
  parseOptions,
  readExpectedRevision,
  readPageSize,
  requirePositionals,
} from "../command-line/arguments.js";
import { newCliIdentifier } from "../local-node/client.js";

export const CONNECTION_CREATE_USAGE =
  "maia connection create --name <name> --executor <codex-cli|claude-code> --root <maia-managed|system-default> [--max-sessions <1..16>] [--command-id <id>]";

const readSessionLimit = (value: string | undefined) => {
  if (value === undefined) return {};
  if (!/^(?:[1-9]|1[0-6])$/u.test(value))
    throw new CliArgumentError(
      "Option '--max-sessions' must be an integer from 1 to 16.",
    );
  return { maxConcurrentSessions: Number(value) };
};
const requireOption = (
  options: ReadonlyMap<string, string>,
  name: `--${string}`,
): string => {
  const value = options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

export const readConnectionCreate = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--executor",
      "--max-sessions",
      "--name",
      "--root",
    ]),
  );
  requirePositionals(parsed.positionals, 0, CONNECTION_CREATE_USAGE);
  return {
    commandId:
      parsed.options.get("--command-id") ?? newCliIdentifier("command"),
    configRootKind: requireOption(parsed.options, "--root"),
    executor: requireOption(parsed.options, "--executor"),
    name: requireOption(parsed.options, "--name"),
    ...readSessionLimit(parsed.options.get("--max-sessions")),
  };
};
export const readConnectionList = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
  requirePositionals(
    parsed.positionals,
    0,
    "maia connection list [--limit <1..100>] [--after <cursor>]",
  );
  const afterCursor = parsed.options.get("--after");
  return {
    limit: readPageSize(parsed.options.get("--limit")),
    ...(afterCursor === undefined ? {} : { afterCursor }),
  };
};
export const readConnectionTarget = (
  tokens: readonly string[],
  usage: string,
) => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 1, usage);
  return { connectionId: parsed.positionals[0] };
};
export const readConnectionLogin = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--device-code"]));
  requirePositionals(
    parsed.positionals,
    1,
    "maia connection login <connection-id> [--device-code]",
  );
  const connectionId = parsed.positionals[0];
  if (connectionId === undefined)
    throw new CliArgumentError("The connection identifier is missing.");
  return { connectionId, deviceCode: parsed.flags.has("--device-code") };
};
export const CONNECTION_LIMIT_USAGE =
  "maia connection limit <connection-id> --max-sessions <1..16> --expected-revision <revision> [--command-id <id>]";

export const readConnectionCapacity = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--max-sessions"]),
  );
  requirePositionals(parsed.positionals, 1, CONNECTION_LIMIT_USAGE);
  return {
    commandId:
      parsed.options.get("--command-id") ?? newCliIdentifier("command"),
    connectionId: parsed.positionals[0],
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    ...readSessionLimit(requireOption(parsed.options, "--max-sessions")),
  };
};
export const CONNECTION_ADD_USAGE =
  "maia connection add <claude|codex> --name <name> [--max-sessions <1..16>] [--device-code]";
const VENDOR_EXECUTORS: ReadonlyMap<string, "claude-code" | "codex-cli"> =
  new Map([
    ["claude", "claude-code"],
    ["codex", "codex-cli"],
  ]);

/** `add` signs a new or existing account in; the vendor word picks the executor. */
export const readConnectionAdd = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--max-sessions", "--name"]),
    new Set(["--device-code"]),
  );
  requirePositionals(parsed.positionals, 1, CONNECTION_ADD_USAGE);
  const executor = VENDOR_EXECUTORS.get(parsed.positionals[0] ?? "");
  if (executor === undefined)
    throw new CliArgumentError(`Usage: ${CONNECTION_ADD_USAGE}`);
  return {
    deviceCode: parsed.flags.has("--device-code"),
    executor,
    name: requireOption(parsed.options, "--name"),
    ...readSessionLimit(parsed.options.get("--max-sessions")),
  };
};

export const CONNECTION_USAGE_USAGE =
  "maia connection usage <connection-id> [--refresh]";
export const readConnectionUsage = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--refresh"]));
  requirePositionals(parsed.positionals, 1, CONNECTION_USAGE_USAGE);
  return {
    connection: parsed.positionals[0] ?? "",
    refresh: parsed.flags.has("--refresh"),
  };
};

export const CONNECTION_SIGNIN_USAGE =
  "maia connection signin <connection-id> [--device-code] [--command-id <id>]";
/** Sign-in through the Node, for a Node on another machine or a client without a terminal. */
export const readConnectionSignin = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id"]),
    new Set(["--device-code"]),
  );
  requirePositionals(parsed.positionals, 1, CONNECTION_SIGNIN_USAGE);
  return {
    commandId:
      parsed.options.get("--command-id") ?? newCliIdentifier("command"),
    connection: parsed.positionals[0] ?? "",
    flow: parsed.flags.has("--device-code")
      ? ("device-code" as const)
      : ("browser" as const),
  };
};

export const readConnectionState = (
  tokens: readonly string[],
  state: "disabled" | "enabled",
) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision"]),
  );
  requirePositionals(
    parsed.positionals,
    1,
    `maia connection ${state === "enabled" ? "enable" : "disable"} <connection-id> --expected-revision <revision> [--command-id <id>]`,
  );
  return {
    commandId:
      parsed.options.get("--command-id") ?? newCliIdentifier("command"),
    connectionId: parsed.positionals[0],
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    state,
  };
};
