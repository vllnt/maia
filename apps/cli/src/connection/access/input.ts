import type { ConnectionScope } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type ParsedOptions,
  parseOptions,
  readPageSize,
  requirePositionals,
} from "../../command-line/index.js";
import { commandIdentifier } from "../../local-node/index.js";

const SCOPE_OPTIONS = ["--container", "--project"] as const;

type PoolMode = "off" | "rotate" | "single";
const isMode = (value: string): value is PoolMode =>
  value === "off" || value === "rotate" || value === "single";
const isState = (value: string): value is "active" | "revoked" =>
  value === "active" || value === "revoked";

/** `--project` names a Project; `--container` names the organizational Workspace. */
const readScope = (
  options: ReadonlyMap<string, string>,
): ConnectionScope | undefined => {
  const project = options.get("--project");
  const container = options.get("--container");
  if (project !== undefined && container !== undefined)
    throw new CliArgumentError("Use one of '--project' or '--container'.");
  if (project !== undefined) return { id: project, kind: "project" };
  return container === undefined
    ? undefined
    : { id: container, kind: "workspace" };
};

const requireScope = (
  options: ReadonlyMap<string, string>,
): ConnectionScope => {
  const scope = readScope(options);
  if (scope === undefined)
    throw new CliArgumentError("Use one of '--project' or '--container'.");
  return scope;
};

const readPage = (options: ReadonlyMap<string, string>) => {
  const afterCursor = options.get("--after");
  return {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    limit: readPageSize(options.get("--limit")),
  };
};

const withScope = (scope: ConnectionScope | undefined) =>
  scope === undefined ? {} : { scope };

export const readGrantList = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      ...SCOPE_OPTIONS,
      "--after",
      "--connection",
      "--limit",
      "--state",
    ]),
  );
  requirePositionals(parsed.positionals, 0);
  const connectionId = parsed.options.get("--connection");
  const state = parsed.options.get("--state");
  if (state !== undefined && !isState(state))
    throw new CliArgumentError(
      "Option '--state' must be 'active' or 'revoked'.",
    );
  return {
    ...readPage(parsed.options),
    ...(connectionId === undefined ? {} : { connectionId }),
    ...withScope(readScope(parsed.options)),
    ...(state === undefined ? {} : { state }),
  };
};

export const readPoolList = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([...SCOPE_OPTIONS, "--after", "--limit"]),
  );
  requirePositionals(parsed.positionals, 0);
  return {
    ...readPage(parsed.options),
    ...withScope(readScope(parsed.options)),
  };
};

/** What `maia connection grant set` takes besides its confirmation flags. */
export const GRANT_SET_OPTIONS: ReadonlySet<string> = new Set([
  ...SCOPE_OPTIONS,
  "--command-id",
]);

/** The command ID is the caller's or a fresh one; the confirmation repeats it. */
export const readGrantPreview = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  const scope = requireScope(parsed.options);
  const connectionId = parsed.positionals[0] ?? "";
  const granted = !parsed.flags.has("--revoke");
  return Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({ commandId, connectionId, granted, scope }),
  );
};

/** What `maia connection pool set` takes besides its confirmation flags. */
export const POOL_SET_OPTIONS: ReadonlySet<string> = new Set([
  ...SCOPE_OPTIONS,
  "--command-id",
  "--mode",
]);

/** The pool's members are the positionals: exact accounts, never `all`. */
export const readPoolPreview = (parsed: ParsedOptions) => {
  const scope = requireScope(parsed.options);
  const mode = parsed.options.get("--mode") ?? "";
  if (!isMode(mode))
    throw new CliArgumentError(
      "Option '--mode' must be 'off', 'rotate' or 'single'.",
    );
  return Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({ commandId, members: parsed.positionals, mode, scope }),
  );
};
