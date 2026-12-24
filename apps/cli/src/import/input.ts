import { resolve } from "node:path";

import {
  type DiscoverySessionsListParameters,
  EXECUTOR_IDS,
  type SessionCreateParameters,
  sessionCreateParametersSchema,
  type SessionHistoryReadParameters,
  type SessionHistorySearchParameters,
} from "@maiaos/sdk";

import {
  CliArgumentError,
  type ParsedOptions,
  parseOptions,
  readLabels,
  readPageSize,
  readPermission,
  readSessionRole,
  readSessionTitle,
  requirePositionals,
} from "../command-line/input/index.js";

import { SOURCES } from "./batch/index.js";

/** The permission the schema accepts for the executor, or undefined when no vendor defines it; `session create` checks its own the same way. */
export const validPermission = (
  permission: string,
  executor: SessionCreateParameters["executor"],
): SessionCreateParameters["permission"] => {
  const valid = sessionCreateParametersSchema.safeParse({
    commandId: "command_validate",
    ...(executor === undefined
      ? { connectionId: "connection_validate" }
      : { executor }),
    expectedRevision: "0",
    hostAuthority: true,
    permission,
    workspaceId: "workspace_validate",
  });
  return valid.success ? valid.data.permission : undefined;
};

type Source = DiscoverySessionsListParameters["sources"][number];

const readSources = (value: string | undefined): readonly Source[] => {
  if (value === undefined) return SOURCES;
  const names = value.split(",");
  const sources = SOURCES.filter((source) => names.includes(source));
  if (sources.length !== names.length || sources.length === 0)
    throw new CliArgumentError(
      "Option '--source' takes claude or codex, comma-separated.",
    );
  return sources;
};

const readDays = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const match = /^([1-9]\d{0,2})d$/u.exec(value);
  const days = Number(match?.[1]);
  if (match === null || days > 365)
    throw new CliArgumentError("Option '--since' takes 1d to 365d.");
  return days;
};

/** A scan page defaults to 50 sessions, more than other lists. */
const readScanLimit = (value: string | undefined): number =>
  value === undefined ? 50 : readPageSize(value);

const readAdoptedFilter = (flags: ReadonlySet<string>) => {
  if (flags.has("--adopted") && flags.has("--not-adopted"))
    throw new CliArgumentError(
      "Options '--adopted' and '--not-adopted' cannot be used together.",
    );
  if (flags.has("--adopted")) return "only" as const;
  return flags.has("--not-adopted") ? ("none" as const) : undefined;
};

export const readScan = (
  tokens: readonly string[],
): DiscoverySessionsListParameters => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--root", "--since", "--source"]),
    new Set(["--adopted", "--include-content", "--not-adopted", "--running"]),
  );
  requirePositionals(parsed.positionals, 0);
  const adopted = readAdoptedFilter(parsed.flags);
  const cursor = parsed.options.get("--after");
  const root = parsed.options.get("--root");
  const sinceDays = readDays(parsed.options.get("--since"));
  return {
    ...(adopted === undefined ? {} : { adopted }),
    ...(cursor === undefined ? {} : { cursor }),
    ...(parsed.flags.has("--include-content")
      ? { includeContentFields: true }
      : {}),
    limit: readScanLimit(parsed.options.get("--limit")),
    ...(parsed.flags.has("--running") ? { observed: "running" as const } : {}),
    ...(root === undefined ? {} : { roots: [root] }),
    ...(sinceDays === undefined ? {} : { sinceDays }),
    sources: readSources(parsed.options.get("--source")),
  };
};

/** `claude:<id>` or `codex:<id>`, the form `maia import scan` prints. */
export const readNativeTarget = (value: string) => {
  const match = /^(claude|codex):(.+)$/u.exec(value);
  if (match?.[2] === undefined)
    throw new CliArgumentError(
      "The vendor session must be claude:<id> or codex:<id>.",
    );
  return {
    executor:
      match[1] === "claude" ? EXECUTOR_IDS.claudeCode : EXECUTOR_IDS.codex,
    nativeId: match[2],
  };
};

const readInteger = (
  value: string | undefined,
  option: string,
  bounds: { readonly maximum: number; readonly minimum: number },
): number | undefined => {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (
    !/^\d+$/u.test(value) ||
    !Number.isSafeInteger(number) ||
    number < bounds.minimum ||
    number > bounds.maximum
  )
    throw new CliArgumentError(
      `Option '${option}' must be an integer from ${String(bounds.minimum)} to ${String(bounds.maximum)}.`,
    );
  return number;
};

export const readHistory = (
  tokens: readonly string[],
): SessionHistoryReadParameters => {
  const parsed = parseOptions(tokens, new Set(["--limit", "--offset"]));
  requirePositionals(parsed.positionals, 1);
  const [target = ""] = parsed.positionals;
  const offset = readInteger(parsed.options.get("--offset"), "--offset", {
    maximum: 1_000_000,
    minimum: 0,
  });
  return {
    limit:
      readInteger(parsed.options.get("--limit"), "--limit", {
        maximum: 50,
        minimum: 1,
      }) ?? 20,
    ...(offset === undefined ? {} : { offset }),
    target: target.includes(":")
      ? { kind: "native", ...readNativeTarget(target) }
      : { kind: "session", sessionId: target },
  };
};

export const readHistorySearch = (
  tokens: readonly string[],
): SessionHistorySearchParameters => {
  const end = tokens.indexOf("--");
  const options = end === -1 ? tokens : tokens.slice(0, end);
  const literal = end === -1 ? [] : tokens.slice(end + 1);
  const parsed = parseOptions(options, new Set(["--limit", "--offset"]));
  const [sessionId, ...words] = [...parsed.positionals, ...literal];
  const query = words.join(" ").trim();
  if (sessionId === undefined || query === "")
    throw new CliArgumentError("Name a Session and the text to find.");
  const offset = readInteger(parsed.options.get("--offset"), "--offset", {
    maximum: Number.MAX_SAFE_INTEGER,
    minimum: 0,
  });
  const limit = parsed.options.get("--limit");
  return {
    limit: limit === undefined ? 20 : readPageSize(limit, 50),
    ...(offset === undefined ? {} : { offset }),
    query,
    sessionId,
  };
};

type NativeTarget = ReturnType<typeof readNativeTarget>;

/** The options an adoption and an attach share, for the native session they name. */
const readClaimOptions = (parsed: ParsedOptions, target: NativeTarget) => {
  const commandId = parsed.options.get("--command-id");
  const permission = parsed.options.get("--permission");
  const hostAuthority = parsed.flags.has("--host-authority");
  if (permission !== undefined && !hostAuthority)
    throw new CliArgumentError(
      "Option '--permission' needs '--host-authority'.",
    );
  const title = readSessionTitle(parsed.options);
  const workspaceId = parsed.options.get("--workspace");
  return {
    ...(parsed.flags.has("--attest-ended")
      ? { attestEnded: true as const }
      : {}),
    ...(commandId === undefined ? {} : { commandId }),
    ...(hostAuthority ? { hostAuthority: true as const } : {}),
    ...readPermission(permission, (value) =>
      validPermission(value, target.executor),
    ),
    ...readLabels(parsed.options.get("--label")),
    ...readSessionRole(parsed.options.get("--role")),
    ...(title === undefined ? {} : { title }),
    ...target,
    ...(workspaceId === undefined ? {} : { workspaceId }),
  };
};

/** An adoption's target and options; `--dry-run` and `--confirm-stdin` choose how it confirms. */
export const readAdopt = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  if (parsed.options.get("--workspace") === undefined)
    throw new CliArgumentError("Option '--workspace' is required.");
  return readClaimOptions(
    parsed,
    readNativeTarget(parsed.positionals[0] ?? ""),
  );
};

const requiredOption = (parsed: ParsedOptions, name: string): string => {
  const value = parsed.options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

/**
 * An attach names a native session by its runtime and the runtime's own id.
 * `--cwd` is the directory it ran in, made absolute here; the Workspace is
 * optional, as the Node finds the one whose checkout is that directory.
 */
export const readAttach = (parsed: ParsedOptions, cwd: string) => {
  requirePositionals(parsed.positionals, 0);
  const executor = requiredOption(parsed, "--runtime");
  const nativeId = requiredOption(parsed, "--external-id");
  if (executor !== EXECUTOR_IDS.claudeCode && executor !== EXECUTOR_IDS.codex)
    throw new CliArgumentError(
      `Option '--runtime' takes ${EXECUTOR_IDS.claudeCode} or ${EXECUTOR_IDS.codex}.`,
    );
  const directory = parsed.options.get("--cwd");
  return {
    ...readClaimOptions(parsed, { executor, nativeId }),
    attach: true as const,
    ...(directory === undefined ? {} : { cwd: resolve(cwd, directory) }),
  };
};
