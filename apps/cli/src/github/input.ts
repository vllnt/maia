import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  missingArgument,
  type OptionSpec,
  parseOptionsWith,
  readExpectedRevision,
  requirePositionals,
} from "../command-line/input/index.js";
import { commandIdentifier } from "../local-node/index.js";

const NONE: OptionSpec = {
  allowed: new Set(),
  allowedFlags: new Set(),
  repeatable: new Set(),
};
const CHANGE_OPTIONS = ["--command-id", "--expected-revision"];

/** The options each command takes; `--author` repeats and joins with a comma. */
export const GITHUB_OPTIONS = {
  create: {
    ...NONE,
    allowed: new Set([
      "--app-id",
      "--command-id",
      "--installation-id",
      "--name",
    ]),
    allowedFlags: new Set(["--private-key-stdin"]),
  },
  link: {
    ...NONE,
    allowed: new Set([
      "--command-id",
      "--connection",
      "--number",
      "--repository",
    ]),
  },
  revoke: { ...NONE, allowed: new Set(CHANGE_OPTIONS) },
  show: NONE,
  status: NONE,
  watch: {
    allowed: new Set([...CHANGE_OPTIONS, "--author"]),
    allowedFlags: new Set(["--off"]),
    repeatable: new Set(["--author"]),
  },
} satisfies Record<string, OptionSpec>;

const required = (options: ReadonlyMap<string, string>, name: string) => {
  const value = options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

const readPositiveInteger = (
  options: ReadonlyMap<string, string>,
  name: `--${string}`,
): number => {
  const value = required(options, name);
  const parsed = /^[1-9]\d{0,15}$/u.test(value) ? Number(value) : 0;
  if (!Number.isSafeInteger(parsed) || parsed < 1)
    throw new CliArgumentError(`Option '${name}' must be a positive integer.`);
  return parsed;
};

/** What `connection github create` reads from its arguments; the key comes on standard input. */
export const readGithubConnectionCreate = (tokens: readonly string[]) => {
  const { flags, options, positionals } = parseOptionsWith(
    tokens,
    GITHUB_OPTIONS.create,
  );
  requirePositionals(positionals, 0);
  if (!flags.has("--private-key-stdin")) throw missingArgument();
  const input = {
    appId: readPositiveInteger(options, "--app-id"),
    installationId: readPositiveInteger(options, "--installation-id"),
    name: required(options, "--name"),
  };
  return Effect.map(
    commandIdentifier(options.get("--command-id")),
    (commandId) => ({ ...input, commandId }),
  );
};

export const readGithubConnectionShow = (tokens: readonly string[]) => {
  const { positionals } = parseOptionsWith(tokens, GITHUB_OPTIONS.show);
  if (positionals.length > 1) requirePositionals(positionals, 1);
  const [connectionId] = positionals;
  return connectionId === undefined ? {} : { connectionId };
};

export const readGithubConnectionRevoke = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(
    tokens,
    GITHUB_OPTIONS.revoke,
  );
  requirePositionals(positionals, 1);
  const expectedRevision = readExpectedRevision(
    options.get("--expected-revision"),
  );
  return Effect.map(
    commandIdentifier(options.get("--command-id")),
    (commandId) => ({
      commandId,
      connectionId: positionals[0] ?? "",
      expectedRevision,
    }),
  );
};

export const readPrLink = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(
    tokens,
    GITHUB_OPTIONS.link,
  );
  requirePositionals(positionals, 1);
  const connectionId = options.get("--connection");
  const input = {
    ...(connectionId === undefined ? {} : { connectionId }),
    number: readPositiveInteger(options, "--number"),
    repository: required(options, "--repository"),
    sessionId: positionals[0] ?? "",
  };
  return Effect.map(
    commandIdentifier(options.get("--command-id")),
    (commandId) => ({ ...input, commandId }),
  );
};

export const readPrStatus = (tokens: readonly string[]) => {
  const { positionals } = parseOptionsWith(tokens, GITHUB_OPTIONS.status);
  requirePositionals(positionals, 1);
  return { sessionId: positionals[0] ?? "" };
};

/** `--off` stops watching; otherwise the link watches, and `--author` replaces its allow-list. */
export const readPrWatch = (tokens: readonly string[]) => {
  const { flags, options, positionals } = parseOptionsWith(
    tokens,
    GITHUB_OPTIONS.watch,
  );
  requirePositionals(positionals, 1);
  const watching = !flags.has("--off");
  const authors = options.get("--author");
  if (!watching && authors !== undefined)
    throw new CliArgumentError("Option '--author' does not go with '--off'.");
  const expectedRevision = readExpectedRevision(
    options.get("--expected-revision"),
  );
  return Effect.map(
    commandIdentifier(options.get("--command-id")),
    (commandId) => ({
      allowedAuthors: authors?.split(",") ?? [],
      commandId,
      expectedRevision,
      linkId: positionals[0] ?? "",
      watching,
    }),
  );
};
