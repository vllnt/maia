import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  parseOptions,
  readExpectedRevision,
  readPageSize,
  requirePositionals,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";

const PORT_LEASE_USAGE =
  "maia port lease --purpose <label> [--session <session-id>] [--count <1..8>] [--preferred <port>] [--command-id <id>]";
const PORT_RENEW_USAGE =
  "maia port renew <lease-id> --expected-revision <revision> [--command-id <id>]";
const PORT_RELEASE_USAGE = "maia port release <lease-id> [--command-id <id>]";
const PORT_LIST_USAGE =
  "maia port list [--session <session-id>] [--limit <1..100>] [--after <cursor>]";

/** The parsed input with its command ID first: the caller's, or a fresh one. */
const withCommandId = <TInput extends object>(
  options: ReadonlyMap<string, string>,
  input: TInput,
) =>
  Effect.map(commandIdentifier(options.get("--command-id")), (commandId) => ({
    commandId,
    ...input,
  }));

const readCount = (value: string | undefined) => {
  if (value === undefined) return {};
  if (!/^[1-8]$/u.test(value))
    throw new CliArgumentError(
      "Option '--count' must be an integer from 1 to 8.",
    );
  return { count: Number(value) };
};

const readPreferred = (value: string | undefined) => {
  if (value === undefined) return {};
  if (!/^[1-9]\d{3,4}$/u.test(value) || Number(value) > 65_535)
    throw new CliArgumentError(
      "Option '--preferred' must be a port from 1024 to 65535.",
    );
  return { preferred: Number(value) };
};

const readSession = (value: string | undefined) =>
  value === undefined ? {} : { sessionId: value };

export const readPortLease = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--count",
      "--preferred",
      "--purpose",
      "--session",
    ]),
  );
  requirePositionals(parsed.positionals, 0, PORT_LEASE_USAGE);
  const purpose = parsed.options.get("--purpose");
  if (purpose === undefined)
    throw new CliArgumentError("Option '--purpose' is required.");
  return withCommandId(parsed.options, {
    purpose,
    ...readCount(parsed.options.get("--count")),
    ...readPreferred(parsed.options.get("--preferred")),
    ...readSession(parsed.options.get("--session")),
  });
};

export const readPortRenew = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision"]),
  );
  requirePositionals(parsed.positionals, 1, PORT_RENEW_USAGE);
  return withCommandId(parsed.options, {
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    leaseId: parsed.positionals[0] ?? "",
  });
};

export const readPortRelease = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--command-id"]));
  requirePositionals(parsed.positionals, 1, PORT_RELEASE_USAGE);
  return withCommandId(parsed.options, {
    leaseId: parsed.positionals[0] ?? "",
  });
};

export const readPortList = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--session"]),
  );
  requirePositionals(parsed.positionals, 0, PORT_LIST_USAGE);
  const afterCursor = parsed.options.get("--after");
  return Effect.succeed({
    limit: readPageSize(parsed.options.get("--limit")),
    ...(afterCursor === undefined ? {} : { afterCursor }),
    ...readSession(parsed.options.get("--session")),
  });
};
