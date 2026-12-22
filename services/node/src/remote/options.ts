import { LOCAL_HOST } from "./command/index.js";
import {
  DEFAULT_INSTALL_PROFILE as DEFAULT_PROFILE,
  DEFAULT_INSTALL_ROOT as DEFAULT_ROOT,
  parseRootSpec,
  PROFILE_PATTERN,
  SSH_HOST_PATTERN,
} from "./host/index.js";
import type { RemoteTarget } from "./output.js";

export type Options = ReadonlyMap<string, string | true>;

type ReadOptions = {
  readonly options: Options;
  readonly positional: readonly string[];
};

const VALUE_OPTIONS = new Set([
  "--config",
  "--contract",
  "--idle-wait",
  "--keep",
  "--node-runtime",
  "--profile",
  "--reason",
  "--release",
  "--repaired",
  "--root",
]);

const FLAG_OPTIONS = new Set([
  "--json",
  "--local",
  "--purge",
  "--restart-busy",
]);

const EMPTY_READ: ReadOptions = { options: new Map(), positional: [] };

const withOption = (
  read: ReadOptions,
  name: string,
  value: string | true,
): ReadOptions => ({
  ...read,
  options: new Map([...read.options, [name, value]]),
});

const readOption = (
  tokens: readonly string[],
  read: ReadOptions,
): ReadOptions | string => {
  const [token = "", value, ...rest] = tokens;
  if (read.options.has(token)) return `Option '${token}' may be used once.`;
  if (FLAG_OPTIONS.has(token)) {
    return readOptions(tokens.slice(1), withOption(read, token, true));
  }
  if (!VALUE_OPTIONS.has(token)) {
    return `Unknown option '${token.slice(0, 64)}'.`;
  }
  return value === undefined || value.startsWith("--")
    ? `Option '${token}' requires a value.`
    : readOptions(rest, withOption(read, token, value));
};

export const readOptions = (
  tokens: readonly string[],
  read: ReadOptions = EMPTY_READ,
): ReadOptions | string => {
  const [token] = tokens;
  if (token === undefined) return read;
  return token.startsWith("--")
    ? readOption(tokens, read)
    : readOptions(tokens.slice(1), {
        ...read,
        positional: [...read.positional, token],
      });
};

export const text = (options: Options, name: string): string | undefined => {
  const value = options.get(name);
  return typeof value === "string" ? value : undefined;
};

export const unexpectedOption = (
  options: Options,
  names: readonly string[],
): string | undefined =>
  [...options.keys()].find((name) => !names.includes(name));

const SSH_HOST_MESSAGE =
  "Name one SSH host (letters, digits, '.', '_', '@' and '-'), or give --local for this machine.";

/** The host a command names: this machine with `--local`, else the one SSH host. */
const hostOf = (read: ReadOptions): string | undefined => {
  const [host, ...rest] = read.positional;
  if (read.options.has("--local")) {
    return host === undefined ? LOCAL_HOST : undefined;
  }
  return host !== undefined && rest.length === 0 && SSH_HOST_PATTERN.test(host)
    ? host
    : undefined;
};

export const parseTarget = (read: ReadOptions): RemoteTarget | string => {
  const host = hostOf(read);
  if (host === undefined) return SSH_HOST_MESSAGE;
  const profile = text(read.options, "--profile") ?? DEFAULT_PROFILE;
  if (!PROFILE_PATTERN.test(profile)) return "The profile name is invalid.";
  const rootText = text(read.options, "--root") ?? DEFAULT_ROOT;
  const root = parseRootSpec(rootText);
  return root === undefined
    ? "The root must be '~/<dir>' or an absolute path of plain names."
    : { host, json: read.options.has("--json"), profile, root, rootText };
};
