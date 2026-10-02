import type { DetectedExecutor } from "@maiaos/protocol";
import { Option, Schema } from "effect";

/**
 * Pure readers for what an installed vendor CLI prints or configures. They
 * keep kinds, versions and a host; they never keep an account identity, a
 * key, a token, a helper command or another environment value.
 */
export type VendorAuth = Pick<DetectedExecutor, "accountKind" | "auth">;
export type VendorEndpoint = NonNullable<DetectedExecutor["endpoint"]>;

const VERSION_PATTERN = /\b(\d+\.\d+\.\d+[0-9A-Za-z.+-]{0,40})/u;
const KIND_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const BASE_URL_KEY = "ANTHROPIC_BASE_URL";

/** `2.1.287 (Claude Code)` and `codex-cli 0.160.0` both read as the dotted version. */
export const parseVersion = (output: string): string | undefined =>
  VERSION_PATTERN.exec(output)?.[1];

const kindOf = (value: string | undefined): string | undefined => {
  const kind = value?.toLowerCase();
  return kind !== undefined && KIND_PATTERN.test(kind) ? kind : undefined;
};

const decodeClaudeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      authMethod: Schema.optional(Schema.String),
      loggedIn: Schema.Boolean,
    }),
  ),
);

/**
 * `claude auth status --json`: exit 0 with `loggedIn: true`, or exit 1 with
 * `loggedIn: false`. The decoder keeps `loggedIn` and `authMethod` and drops
 * every other field, the account's email among them.
 */
export const parseClaudeStatus = (
  exitCode: number,
  stdout: string,
): VendorAuth => {
  const status = decodeClaudeStatus(stdout.trim());
  if (Option.isNone(status)) return { auth: "unknown" };
  if (status.value.loggedIn && exitCode === 0) {
    const kind = kindOf(status.value.authMethod);
    return kind === undefined
      ? { auth: "vendor-login" }
      : { accountKind: kind, auth: "vendor-login" };
  }
  return !status.value.loggedIn && exitCode !== 0
    ? { auth: "none" }
    : { auth: "unknown" };
};

/**
 * `codex login status` prints `Logged in using ChatGPT`, `Logged in using an
 * API key - …` (Maia keeps no part of the masked key) or `Not logged in`.
 */
export const parseCodexStatus = (
  exitCode: number,
  output: string,
): VendorAuth => {
  if (exitCode === 0 && /^Logged in using ChatGPT\b/mu.test(output))
    return { accountKind: "chatgpt", auth: "vendor-login" };
  if (exitCode === 0 && /^Logged in using an API key\b/mu.test(output))
    return { accountKind: "api-key", auth: "vendor-login" };
  return exitCode !== 0 && /^Not logged in\b/mu.test(output)
    ? { auth: "none" }
    : { auth: "unknown" };
};

/** The host (and port) of an http(s) URL; anything else is no endpoint. */
export const endpointHost = (value: string | undefined): string | undefined => {
  if (value === undefined || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  return /^[A-Za-z0-9.[\]:-]{1,260}$/u.test(url.host) ? url.host : undefined;
};

const decodeClaudeSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      apiKeyHelper: Schema.optional(Schema.Unknown),
      env: Schema.optional(
        Schema.Struct({ [BASE_URL_KEY]: Schema.optional(Schema.Unknown) }),
      ),
    }),
  ),
);

/**
 * `~/.claude/settings.json`: a custom endpoint is `env.ANTHROPIC_BASE_URL`
 * with an `apiKeyHelper`. The decoder keeps those two keys and drops every
 * other value, the other `env` entries included; Maia checks that the helper
 * exists and never runs it.
 */
export const readClaudeEndpoint = (
  settings: string,
): undefined | VendorEndpoint => {
  const decoded = decodeClaudeSettings(settings);
  if (Option.isNone(decoded)) return undefined;
  const baseUrl = decoded.value.env?.[BASE_URL_KEY];
  const host = endpointHost(typeof baseUrl === "string" ? baseUrl : undefined);
  const helper = decoded.value.apiKeyHelper;
  return host !== undefined && typeof helper === "string" && helper.length > 0
    ? { credential: "helper", host }
    : undefined;
};

type TomlTable = {
  readonly name: readonly string[];
  readonly values: ReadonlyMap<string, string>;
};

const unquote = (key: string): string =>
  /^"(.*)"$/u.exec(key)?.[1] ?? /^'(.*)'$/u.exec(key)?.[1] ?? key;

/** `a."b.c".d` → `["a", "b.c", "d"]`; quoted segments keep their dots. */
const keyPath = (text: string): readonly string[] =>
  (text.match(/"[^"]*"|'[^']*'|[^.\s]+/gu) ?? []).map(unquote);

const stringValue = (raw: string): string | undefined =>
  /^"((?:[^"\\]|\\.)*)"/u.exec(raw)?.[1] ?? /^'([^']*)'/u.exec(raw)?.[1];

/** Keys whose text setup reads; any other key keeps an empty marker. */
const READ_KEYS = new Set(["base_url", "model_provider"]);
const HEADER = /^\[([^[\]]+)\]\s*(?:#.*)?$/u;
const PAIR = /^((?:"[^"]*"|'[^']*'|[A-Za-z0-9_.-])+?)\s*=\s*(.*)$/u;

/** One `key = value` line: its markers, and `auth.command` for an inline auth table. */
const pairEntries = (
  key: readonly string[],
  value: string,
): readonly (readonly [string, string])[] => {
  const last = key.at(-1) ?? "";
  const joined = key.join("\u0000");
  return [
    [joined, READ_KEYS.has(last) ? value : ""],
    ...(last === "auth" && /^\{.*\bcommand\s*=/u.test(value)
      ? [[`${joined}\u0000command`, ""] as const]
      : []),
  ];
};

/**
 * The `config.toml` lines setup needs: table headers and `key = value`
 * pairs. `base_url` and `model_provider` keep their text; every other key,
 * `auth`, `command` and `env_key` among them, keeps an empty marker.
 */
const tomlTables = (text: string): readonly TomlTable[] =>
  text.split(/\r?\n/u).reduce<readonly TomlTable[]>(
    (tables, rawLine) => {
      const line = rawLine.trim();
      const header = HEADER.exec(line)?.[1];
      if (header !== undefined)
        return [...tables, { name: keyPath(header), values: new Map() }];
      const pair = PAIR.exec(line);
      const current = tables.at(-1);
      if (pair?.[1] === undefined || pair[2] === undefined || !current)
        return tables;
      const values = new Map([
        ...current.values,
        ...pairEntries(keyPath(pair[1]), pair[2]),
      ]);
      return [...tables.slice(0, -1), { name: current.name, values }];
    },
    [{ name: [], values: new Map() }],
  );

const sameName = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length &&
  left.every((segment, index) => segment === right[index]);

const tableNamed = (
  tables: readonly TomlTable[],
  name: readonly string[],
): TomlTable | undefined =>
  tables.find((candidate) => sameName(candidate.name, name));

/**
 * `~/.codex/config.toml`: a custom endpoint is a top-level `model_provider`
 * other than `openai` whose `[model_providers.<name>]` table has a
 * `base_url` and either an `auth` command (a helper) or an `env_key`.
 */
export const readCodexEndpoint = (
  config: string,
): undefined | VendorEndpoint => {
  const tables = tomlTables(config);
  const provider = stringValue(tables[0]?.values.get("model_provider") ?? "");
  if (provider === undefined || provider === "" || provider === "openai")
    return undefined;
  const base = ["model_providers", provider];
  const table = tableNamed(tables, base);
  const host = endpointHost(stringValue(table?.values.get("base_url") ?? ""));
  if (host === undefined) return undefined;
  const helper =
    tableNamed(tables, [...base, "auth"])?.values.has("command") === true ||
    table?.values.has("auth\u0000command") === true;
  if (helper) return { credential: "helper", host };
  return table?.values.has("env_key") === true
    ? { credential: "env-key", host }
    : undefined;
};
