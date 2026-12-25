import { type DetectedExecutor, isEndpointBaseUrl } from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { isBoundedVersion } from "../../../version/index.js";

/**
 * Pure readers for what an installed vendor CLI prints or configures. They
 * keep kinds, versions, a host and a safe gateway hint; they never keep an account identity, a
 * key, a token, a helper command or another environment value. The one
 * exception, `readClaudeEndpointLaunch`, hands a launch the base URL and
 * helper command it passes to the worker, and nothing else.
 */
export type VendorAuth = Pick<DetectedExecutor, "accountKind" | "auth">;
export type VendorEndpoint = NonNullable<DetectedExecutor["endpoint"]>;
/**
 * What a CLI's config says about a custom endpoint: one Maia can name, none
 * (the vendor's own sign-in applies), or one it cannot read, which reports
 * the sign-in as unknown instead of guessing.
 */
export type EndpointReading =
  | { readonly endpoint: VendorEndpoint; readonly kind: "endpoint" }
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" };

const NONE: EndpointReading = { kind: "none" };
const UNREADABLE: EndpointReading = { kind: "unreadable" };
const found = (endpoint: VendorEndpoint): EndpointReading => ({
  endpoint,
  kind: "endpoint",
});

const VERSION_PATTERN = /\b(\d+\.\d+\.\d+[0-9A-Za-z.+-]{0,40})/u;
const KIND_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const BASE_URL_KEY = "ANTHROPIC_BASE_URL";

/** `2.1.287 (Claude Code)` and `codex-cli 0.160.0` both read as the dotted version. */
export const parseVersion = (output: string): string | undefined =>
  VERSION_PATTERN.exec(output)?.[1];

/** The line Codex prints for its own version, as long as a version may be. */
const CODEX_VERSION_LINE = /^codex-cli v?([0-9A-Za-z.+-]{1,64})$/u;

/**
 * The version on the line Codex prints for itself (`codex-cli 0.160.0`, or
 * `codex-cli v0.160.0`), when a bounded SemVer 2.0.0 version, the same bound
 * a Session start reads Codex's version with. Every other line, such as an
 * update notice, is not Codex's version.
 */
export const parseCodexVersion = (output: string): string | undefined =>
  output
    .split("\n")
    .map((line) => CODEX_VERSION_LINE.exec(line.trim())?.[1])
    .find((version) => version !== undefined && isBoundedVersion(version));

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
 * `codex login status` prints `Logged in using ChatGPT`, an API key line
 * (`API key configured - …` from 0.170, `Logged in using an API key - …`
 * before; Maia keeps no part of the masked key) or `Not logged in`.
 */
export const parseCodexStatus = (
  exitCode: number,
  output: string,
): VendorAuth => {
  if (exitCode === 0 && /^Logged in using ChatGPT\b/mu.test(output))
    return { accountKind: "chatgpt", auth: "vendor-login" };
  if (
    exitCode === 0 &&
    /^(?:API key configured|Logged in using an API key)\b/mu.test(output)
  )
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

/** Keep a shell-inert gateway root; never copy URL credentials, query or fragment. */
const gatewayHint = (value: unknown): string => {
  let base = "<url>";
  if (
    typeof value === "string" &&
    value.length <= 2048 &&
    /^[A-Za-z0-9:/.[\]_-]+$/u.test(value) &&
    URL.canParse(value)
  ) {
    const url = new URL(value);
    const secure =
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/u.test(url.hostname));
    if (secure) {
      const path = url.pathname.replace(/\/+$/u, "").replace(/\/v1$/u, "");
      if (!path.endsWith("/") && !path.endsWith("/v1")) {
        const root = `${url.origin}${path}`;
        base = root.includes("[") || root.includes("]") ? `'${root}'` : root;
      }
    }
  }
  return `maia login gateway --name <name> --base-url ${base} --api-key-stdin`;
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
 * What a Claude worker on a `cli-config` account takes from the user's
 * settings for one launch: the endpoint's base URL and host, and the helper
 * command that prints its key. Maia holds them in memory for that launch,
 * never stores, logs or runs them.
 */
export type ClaudeEndpointLaunch = {
  readonly apiKeyHelper: string;
  readonly baseUrl: string;
  readonly host: string;
};

/**
 * A CLI's base URL as `isEndpointBaseUrl` accepts it, after the rewrites
 * every HTTP client makes: a lower-case host, no default port and no
 * trailing slash (`https://API.example.com:443/v1/` reads as
 * `https://api.example.com/v1`). Credentials, a query, a fragment, a
 * non-printable character or any form the rule still refuses leave none.
 */
const endpointBaseUrl = (value: string): string | undefined => {
  if (!/^[!-~]+$/u.test(value) || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (
    url.username !== "" ||
    url.password !== "" ||
    value.includes("?") ||
    value.includes("#")
  )
    return undefined;
  const canonical = `${url.origin}${url.pathname.replace(/\/$/u, "")}`;
  return isEndpointBaseUrl(canonical) ? canonical : undefined;
};

/**
 * The base URL in canonical form, its host and the helper, or none without
 * a base URL. A settings file Maia cannot decode, a base URL the endpoint
 * rule refuses or a missing helper is unreadable, so setup records no
 * account that every worker launch would refuse.
 */
const claudeEndpointValues = (
  settings: string,
): ClaudeEndpointLaunch | typeof NONE | typeof UNREADABLE => {
  const decoded = decodeClaudeSettings(settings);
  if (Option.isNone(decoded)) return UNREADABLE;
  const baseUrl = decoded.value.env?.[BASE_URL_KEY];
  if (baseUrl === undefined) return NONE;
  const url =
    typeof baseUrl === "string" ? endpointBaseUrl(baseUrl) : undefined;
  const host = endpointHost(url);
  const helper = decoded.value.apiKeyHelper;
  return url !== undefined &&
    host !== undefined &&
    typeof helper === "string" &&
    helper.length > 0
    ? { apiKeyHelper: helper, baseUrl: url, host }
    : UNREADABLE;
};

/**
 * `~/.claude/settings.json`: a custom endpoint is `env.ANTHROPIC_BASE_URL`
 * with an `apiKeyHelper`. The decoder keeps those two keys and drops every
 * other value, the other `env` entries included; Maia checks that the helper
 * exists and never runs it.
 */
export const readClaudeEndpoint = (settings: string): EndpointReading => {
  const values = claudeEndpointValues(settings);
  return "host" in values
    ? found({
        credential: "helper",
        hint: gatewayHint(values.baseUrl),
        host: values.host,
      })
    : values;
};

/**
 * The same two keys for a worker launch, base URL and helper command
 * included; anything else in the file never leaves this reader.
 */
export const readClaudeEndpointLaunch = (
  settings: string,
): ClaudeEndpointLaunch | undefined => {
  const values = claudeEndpointValues(settings);
  return "host" in values ? values : undefined;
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
/** `[table]` or `[[array.of.tables]]`; an array entry keeps its own marker name. */
const HEADER = /^(\[\[?)([^[\]]+)\]\]?\s*(?:#.*)?$/u;
const PAIR = /^((?:"[^"]*"|'[^']*'|[A-Za-z0-9_.-])+?)\s*=\s*(.*)$/u;
/** A config longer than this reads as unreadable rather than costing the event loop. */
const MAXIMUM_LINES = 10_000;

type MutableTable = { name: readonly string[]; values: Map<string, string> };

/** One `key = value` line into its table: markers, and `auth.command` for an inline auth table. */
const addPair = (
  table: MutableTable,
  key: readonly string[],
  value: string,
) => {
  const last = key.at(-1) ?? "";
  const joined = key.join("\u0000");
  table.values.set(joined, READ_KEYS.has(last) ? value : "");
  if (last === "auth" && /^\{.*\bcommand\s*=/u.test(value))
    table.values.set(`${joined}\u0000command`, "");
};

/**
 * The `config.toml` lines setup needs: table headers and `key = value`
 * pairs. `base_url` and `model_provider` keep their text; every other key,
 * `auth`, `command` and `env_key` among them, keeps an empty marker.
 */
const tomlTables = (lines: readonly string[]): readonly TomlTable[] => {
  const tables: MutableTable[] = [{ name: [], values: new Map() }];
  lines.forEach((rawLine) => {
    const line = rawLine.trim();
    const header = HEADER.exec(line);
    if (header?.[2] !== undefined) {
      const name = keyPath(header[2]);
      tables.push({
        name: header[1] === "[[" ? ["[[", ...name] : name,
        values: new Map(),
      });
      return;
    }
    const pair = PAIR.exec(line);
    const current = tables.at(-1);
    if (pair?.[1] !== undefined && pair[2] !== undefined && current)
      addPair(current, keyPath(pair[1]), pair[2]);
  });
  return tables;
};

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
 * `base_url` and either an `auth` command (a helper) or an `env_key`. A
 * provider Maia cannot resolve that way reads as unreadable.
 */
export const readCodexEndpoint = (config: string): EndpointReading => {
  const lines = config.split(/\r?\n/u);
  if (lines.length > MAXIMUM_LINES) return UNREADABLE;
  const tables = tomlTables(lines);
  const provider = stringValue(tables[0]?.values.get("model_provider") ?? "");
  if (provider === undefined || provider === "" || provider === "openai")
    return tables[0]?.values.has("model_provider") === true &&
      provider === undefined
      ? UNREADABLE
      : NONE;
  const base = ["model_providers", provider];
  const table = tableNamed(tables, base);
  const host = endpointHost(stringValue(table?.values.get("base_url") ?? ""));
  if (host === undefined) return UNREADABLE;
  const helper =
    tableNamed(tables, [...base, "auth"])?.values.has("command") === true ||
    table?.values.has("auth\u0000command") === true;
  if (helper) return found({ credential: "helper", host });
  return table?.values.has("env_key") === true
    ? found({ credential: "env-key", host })
    : UNREADABLE;
};
