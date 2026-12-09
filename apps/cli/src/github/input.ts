import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  missingArgument,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  readExpectedRevision,
  requirePositionals,
} from "../command-line/input/index.js";
import { TWO_PHASE_FLAGS } from "../command-line/two-phase/index.js";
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
  logs: { ...NONE, allowed: new Set(["--check-run"]) },
  rerun: {
    ...NONE,
    allowed: new Set(["--command-id"]),
    allowedFlags: new Set(TWO_PHASE_FLAGS),
  },
  revoke: { ...NONE, allowed: new Set(CHANGE_OPTIONS) },
  show: NONE,
  status: NONE,
  unlink: { ...NONE, allowed: new Set(CHANGE_OPTIONS) },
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

/** The pull request a link names: its address on github.com, or `--repository` and `--number`. */
const linkTarget = (
  options: ReadonlyMap<string, string>,
  url: string | undefined,
) => {
  if (url === undefined)
    return {
      number: readPositiveInteger(options, "--number"),
      repository: required(options, "--repository"),
    };
  if (options.has("--number") || options.has("--repository"))
    throw new CliArgumentError(
      "Name the pull request by its address or by '--repository' and '--number', not both.",
    );
  return { url };
};

/** `pr link <session-id> [<url>]`: the Node checks the address's grammar. */
export const readPrLink = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(
    tokens,
    GITHUB_OPTIONS.link,
  );
  requirePositionals(positionals, positionals.length === 2 ? 2 : 1);
  const [sessionId = "", url] = positionals;
  const connectionId = options.get("--connection");
  const input = {
    ...(connectionId === undefined ? {} : { connectionId }),
    ...linkTarget(options, url),
    sessionId,
  };
  return Effect.map(
    commandIdentifier(options.get("--command-id")),
    (commandId) => ({ ...input, commandId }),
  );
};

export const readPrUnlink = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(
    tokens,
    GITHUB_OPTIONS.unlink,
  );
  requirePositionals(positionals, 1);
  const expectedRevision = readExpectedRevision(
    options.get("--expected-revision"),
  );
  return Effect.map(
    commandIdentifier(options.get("--command-id")),
    (commandId) => ({
      commandId,
      expectedRevision,
      linkId: positionals[0] ?? "",
    }),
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

/** `pr checks log read <link-id> [--check-run <check-run-id>]`: without `--check-run`, the head commit's failed runs. */
export const readPrChecksLogs = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(
    tokens,
    GITHUB_OPTIONS.logs,
  );
  requirePositionals(positionals, 1);
  return {
    ...(options.has("--check-run")
      ? { checkRunId: readPositiveInteger(options, "--check-run") }
      : {}),
    linkId: positionals[0] ?? "",
  };
};

/** `pr checks rerun <link-id>`: what its preview names. */
export const readPrChecksRerun = ({ options, positionals }: ParsedOptions) => {
  requirePositionals(positionals, 1);
  return Effect.map(
    commandIdentifier(options.get("--command-id")),
    (commandId) => ({ commandId, linkId: positionals[0] ?? "" }),
  );
};
