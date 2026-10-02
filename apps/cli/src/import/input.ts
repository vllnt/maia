import type {
  DiscoverySessionsListParameters,
  SessionHistoryReadParameters,
} from "@maiaos/sdk";

import {
  CliArgumentError,
  parseOptions,
  readPageSize,
  requirePositionals,
} from "../command-line/index.js";

export const SCAN_USAGE =
  "maia import scan [--source claude,codex,t3] [--since <days>d] [--root <path>] [--include-content] [--limit <1..100>] [--cursor <cursor>]";
export const APPLY_USAGE = "maia import apply <preview-id>";
export const HISTORY_USAGE =
  "maia session history <session-id|claude:<id>|codex:<id>> [--offset <n>] [--limit <1..50>]";
export const ADOPT_USAGE =
  "maia session adopt <claude|codex>:<native-id> --workspace <workspace-id> [--attest-ended] [--command-id <id>]";

type Source = DiscoverySessionsListParameters["sources"][number];
const SOURCES: readonly Source[] = ["claude", "codex", "t3"];

const readSources = (value: string | undefined): readonly Source[] => {
  if (value === undefined) return SOURCES;
  const names = value.split(",");
  const sources = SOURCES.filter((source) => names.includes(source));
  if (sources.length !== names.length || sources.length === 0)
    throw new CliArgumentError(
      "Option '--source' takes claude, codex or t3, comma-separated.",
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

export const readScan = (
  tokens: readonly string[],
): DiscoverySessionsListParameters => {
  const parsed = parseOptions(
    tokens,
    new Set(["--cursor", "--limit", "--root", "--since", "--source"]),
    new Set(["--include-content"]),
  );
  requirePositionals(parsed.positionals, 0, SCAN_USAGE);
  const cursor = parsed.options.get("--cursor");
  const root = parsed.options.get("--root");
  const sinceDays = readDays(parsed.options.get("--since"));
  return {
    ...(cursor === undefined ? {} : { cursor }),
    ...(parsed.flags.has("--include-content")
      ? { includeContentFields: true }
      : {}),
    limit: readScanLimit(parsed.options.get("--limit")),
    ...(root === undefined ? {} : { roots: [root] }),
    ...(sinceDays === undefined ? {} : { sinceDays }),
    sources: readSources(parsed.options.get("--source")),
  };
};

/** `claude:<id>` or `codex:<id>`, the form `maia import scan` prints. */
export const readNativeTarget = (value: string, usage: string) => {
  const match = /^(claude|codex):(.+)$/u.exec(value);
  if (match?.[2] === undefined) throw new CliArgumentError(`Usage: ${usage}`);
  return {
    executor:
      match[1] === "claude" ? ("claude-code" as const) : ("codex-cli" as const),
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
    !/^\d{1,7}$/u.test(value) ||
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
  requirePositionals(parsed.positionals, 1, HISTORY_USAGE);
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
      ? { kind: "native", ...readNativeTarget(target, HISTORY_USAGE) }
      : { kind: "session", sessionId: target },
  };
};

export const readAdopt = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--workspace"]),
    new Set(["--attest-ended"]),
  );
  requirePositionals(parsed.positionals, 1, ADOPT_USAGE);
  const workspaceId = parsed.options.get("--workspace");
  if (workspaceId === undefined)
    throw new CliArgumentError("Option '--workspace' is required.");
  const commandId = parsed.options.get("--command-id");
  return {
    ...(parsed.flags.has("--attest-ended")
      ? { attestEnded: true as const }
      : {}),
    ...(commandId === undefined ? {} : { commandId }),
    ...readNativeTarget(parsed.positionals[0] ?? "", ADOPT_USAGE),
    workspaceId,
  };
};

export const readApply = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 1, APPLY_USAGE);
  const [previewId = ""] = parsed.positionals;
  if (previewId.startsWith("adopt_"))
    return { kind: "adopt" as const, previewId };
  if (previewId.startsWith("t3import_"))
    return { kind: "t3import" as const, previewId };
  throw new CliArgumentError(
    "A preview ID starts with adopt_ or t3import_; run 'maia import scan' or 'maia session adopt' first.",
  );
};
