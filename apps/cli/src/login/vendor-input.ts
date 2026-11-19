import { EXECUTOR_IDS, type VendorExecutorId } from "@maiaos/sdk";

import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/index.js";

export type Vendor = "claude" | "codex";
type VendorExecutor = VendorExecutorId;

const EXECUTORS: ReadonlyMap<string, VendorExecutor> = new Map([
  ["claude", EXECUTOR_IDS.claudeCode],
  ["codex", EXECUTOR_IDS.codex],
]);

export const vendorExecutor = (vendor: string): undefined | VendorExecutor =>
  EXECUTORS.get(vendor);

export type VendorLoginInput = {
  readonly deviceCode: boolean;
  readonly executor: VendorExecutor;
  readonly maxConcurrentSessions?: number;
  readonly name?: string;
  readonly vendor: Vendor;
};

const readSessionLimit = (value: string | undefined) => {
  if (value === undefined) return {};
  if (!/^(?:[1-9]|[1-5][0-9]|6[0-4])$/u.test(value))
    throw new CliArgumentError(
      "Option '--max-sessions' must be an integer from 1 to 64.",
    );
  return { maxConcurrentSessions: Number(value) };
};

/** `maia login claude|codex`: the name is optional; Maia proposes the next free one. */
export const readVendorLogin = (
  tokens: readonly string[],
): VendorLoginInput => {
  const parsed = parseOptions(
    tokens,
    new Set(["--max-sessions", "--name"]),
    new Set(["--device-code"]),
  );
  requirePositionals(parsed.positionals, 1);
  const vendor = parsed.positionals[0] ?? "";
  const executor = vendorExecutor(vendor);
  if (executor === undefined || (vendor !== "claude" && vendor !== "codex"))
    throw new CliArgumentError("The vendor must be claude or codex.");
  const name = parsed.options.get("--name");
  return {
    deviceCode: parsed.flags.has("--device-code"),
    executor,
    vendor,
    ...(name === undefined ? {} : { name }),
    ...readSessionLimit(parsed.options.get("--max-sessions")),
  };
};

/** `codex-1`, `codex-2`, …: the lowest number no account uses yet. */
export const nextFreeName = (
  vendor: Vendor,
  taken: ReadonlySet<string>,
): string => {
  const candidate = (index: number): string =>
    taken.has(`${vendor}-${String(index)}`)
      ? candidate(index + 1)
      : `${vendor}-${String(index)}`;
  return candidate(1);
};
