import {
  CliArgumentError,
  parseOptions,
  readExpectedRevision,
  readPageSize,
  requirePositionals,
} from "../command-line/index.js";

const readSessionLimit = (value: string | undefined) => {
  if (value === undefined) return {};
  if (!/^(?:[1-9]|[1-5][0-9]|6[0-4])$/u.test(value))
    throw new CliArgumentError(
      "Option '--max-sessions' must be an integer from 1 to 64.",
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
      "--harness",
      "--max-sessions",
      "--name",
      "--root",
    ]),
  );
  requirePositionals(parsed.positionals, 0);
  return {
    commandId: parsed.options.get("--command-id"),
    configRootKind: requireOption(parsed.options, "--root"),
    executor: requireOption(parsed.options, "--harness"),
    name: requireOption(parsed.options, "--name"),
    ...readSessionLimit(parsed.options.get("--max-sessions")),
  };
};
export const readConnectionList = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
  requirePositionals(parsed.positionals, 0);
  const afterCursor = parsed.options.get("--after");
  return {
    limit: readPageSize(parsed.options.get("--limit")),
    ...(afterCursor === undefined ? {} : { afterCursor }),
  };
};
export const readConnectionTarget = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 1);
  return { connectionId: parsed.positionals[0] };
};
export const readConnectionCapacity = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--max-sessions"]),
  );
  requirePositionals(parsed.positionals, 1);
  return {
    commandId: parsed.options.get("--command-id"),
    connectionId: parsed.positionals[0],
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    ...readSessionLimit(requireOption(parsed.options, "--max-sessions")),
  };
};
export const readConnectionUsage = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--refresh"]));
  requirePositionals(parsed.positionals, 1);
  return {
    connection: parsed.positionals[0] ?? "",
    refresh: parsed.flags.has("--refresh"),
  };
};

/** The flow a sign-in names, a device code or a pasted code; with neither, the account's executor decides. */
const readSigninFlow = (flags: ReadonlySet<string>) => {
  if (flags.has("--device-code") && flags.has("--pasted-code"))
    throw new CliArgumentError(
      "Give '--device-code' or '--pasted-code', not both.",
    );
  if (flags.has("--pasted-code")) return "pasted-code" as const;
  return flags.has("--device-code") ? ("device-code" as const) : undefined;
};

/** Sign-in through the Node, for a Node on another machine or a client without a terminal. */
export const readConnectionSignin = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id"]),
    new Set(["--device-code", "--pasted-code"]),
  );
  requirePositionals(parsed.positionals, 1);
  return {
    commandId: parsed.options.get("--command-id"),
    connection: parsed.positionals[0] ?? "",
    flow: readSigninFlow(parsed.flags),
  };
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
export const readConnectionLoginComplete = (tokens: readonly string[]) => {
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
    loginId: readLoginId(requireOption(parsed.options, "--login")),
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
  requirePositionals(parsed.positionals, 1);
  return {
    commandId: parsed.options.get("--command-id"),
    connectionId: parsed.positionals[0],
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    state,
  };
};

/** `maia connection models list --connection <connection>`: a bounded read of a gateway's models. */
export const readConnectionModels = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--connection"]));
  requirePositionals(parsed.positionals, 0);
  return { connectionId: requireOption(parsed.options, "--connection") };
};
