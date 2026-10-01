import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/arguments.js";

export type Vendor = "claude" | "codex";
export type VendorExecutor = "claude-code" | "codex-cli";

export const LOGIN_VENDOR_USAGE =
  "maia login <claude|codex> [--name <name>] [--device-code] [--max-sessions <1..16>]";

const EXECUTORS: ReadonlyMap<string, VendorExecutor> = new Map([
  ["claude", "claude-code"],
  ["codex", "codex-cli"],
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
  if (!/^(?:[1-9]|1[0-6])$/u.test(value))
    throw new CliArgumentError(
      "Option '--max-sessions' must be an integer from 1 to 16.",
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
  requirePositionals(parsed.positionals, 1, LOGIN_VENDOR_USAGE);
  const vendor = parsed.positionals[0] ?? "";
  const executor = vendorExecutor(vendor);
  if (executor === undefined || (vendor !== "claude" && vendor !== "codex"))
    throw new CliArgumentError(`Usage: ${LOGIN_VENDOR_USAGE}`);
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
