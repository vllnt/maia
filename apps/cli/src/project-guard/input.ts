import {
  type ApprovalGrants,
  BROWSER_NETWORK_SCOPES,
  type BrowserNetworkScope,
  COORDINATOR_APPROVAL_GRANTS,
  SESSION_GUARD_BOUNDS,
  type SessionGuardLimits,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type ParsedOptions,
  parseOptions,
  readExpectedRevision,
  requirePositionals,
} from "../command-line/input/index.js";
import { commandIdentifier } from "../local-node/index.js";

/** A preview takes all four limits: a confirmed change replaces the whole guard. */
const LIMIT_OPTIONS = {
  maxDepth: "--max-depth",
  maxLeasesPerSession: "--max-leases-per-session",
  maxLiveChildren: "--max-live-children",
  maxMessagesPerMinute: "--max-messages-per-minute",
} as const satisfies Record<keyof SessionGuardLimits, string>;

/** An integer inside the SDK's bounds of `limit`; the SDK schema checks it again. */
const readLimit = (
  options: ReadonlyMap<string, string>,
  limit: keyof SessionGuardLimits,
): number => {
  const option = LIMIT_OPTIONS[limit];
  const value = options.get(option) ?? "";
  const { maximum, minimum } = SESSION_GUARD_BOUNDS[limit];
  const parsed = /^\d{1,4}$/u.test(value) ? Number(value) : 0;
  if (parsed < minimum || parsed > maximum)
    throw new CliArgumentError(
      `Option '${option}' must be an integer from ${String(minimum)} to ${String(maximum)}.`,
    );
  return parsed;
};

const readLimits = (
  options: ReadonlyMap<string, string>,
): SessionGuardLimits => ({
  maxDepth: readLimit(options, "maxDepth"),
  maxLeasesPerSession: readLimit(options, "maxLeasesPerSession"),
  maxLiveChildren: readLimit(options, "maxLiveChildren"),
  maxMessagesPerMinute: readLimit(options, "maxMessagesPerMinute"),
});

const GRANT_OPTIONS = { coordinator: "--approval-coordinator" } as const;

/** The coordinator grant a person names, checked against its levels; the SDK schema checks it again. */
const readGrants = (
  options: ReadonlyMap<string, string>,
): Partial<ApprovalGrants> | undefined => {
  const option = GRANT_OPTIONS.coordinator;
  const value = options.get(option);
  if (value === undefined) return undefined;
  const levels: readonly string[] = COORDINATOR_APPROVAL_GRANTS;
  if (!levels.includes(value))
    throw new CliArgumentError(
      `Option '${option}' must be ${levels.join(", ")}.`,
    );
  return { coordinator: value as ApprovalGrants["coordinator"] };
};

const BROWSER_NETWORK_OPTION = "--browser-network";

const BROWSER_NETWORK_NAMES: readonly string[] = BROWSER_NETWORK_SCOPES;
const isBrowserNetwork = (value: string): value is BrowserNetworkScope =>
  BROWSER_NETWORK_NAMES.includes(value);

/** Whether the Project's Session browsers may reach loopback and private addresses; unnamed keeps the current one. */
const readBrowserNetwork = (
  options: ReadonlyMap<string, string>,
): { readonly browserNetwork?: BrowserNetworkScope } => {
  const value = options.get(BROWSER_NETWORK_OPTION);
  if (value === undefined) return {};
  if (!isBrowserNetwork(value))
    throw new CliArgumentError(
      `Option '${BROWSER_NETWORK_OPTION}' must be ${BROWSER_NETWORK_SCOPES.join(" or ")}.`,
    );
  return { browserNetwork: value };
};

export const readGuardShow = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 1);
  return { projectId: parsed.positionals[0] ?? "" };
};

/** What `maia project guard set` takes besides its confirmation flags. */
export const GUARD_OPTIONS: ReadonlySet<string> = new Set([
  BROWSER_NETWORK_OPTION,
  "--command-id",
  "--expected-revision",
  ...Object.values(LIMIT_OPTIONS),
  ...Object.values(GRANT_OPTIONS),
]);

/** The command ID is the caller's or a fresh one; the confirmation repeats it. */
export const readGuardPreview = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  const expectedRevision = readExpectedRevision(
    parsed.options.get("--expected-revision"),
  );
  const limits = readLimits(parsed.options);
  const approvalGrants = readGrants(parsed.options);
  const browserNetwork = readBrowserNetwork(parsed.options);
  return Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({
      ...(approvalGrants === undefined ? {} : { approvalGrants }),
      ...browserNetwork,
      commandId,
      expectedRevision,
      limits,
      projectId: parsed.positionals[0] ?? "",
    }),
  );
};
