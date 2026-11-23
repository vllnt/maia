import type { NodeSettings } from "./schema.js";

/**
 * The canary line whose numbered builds carry the deprecated variables below.
 * A build of any other line, such as `0.2.0-canary.1`, ignores them all.
 */
export const DEPRECATED_VARIABLES_CANARY_LINE = "0.1.0";

/**
 * An environment variable that a `config.toml` key replaced. It stays a
 * deprecated alias up to `lastCanary`, the last canary of
 * `DEPRECATED_VARIABLES_CANARY_LINE` that reads it; a build after that canary
 * ignores it, and a tooling test names an entry that is still listed then. A
 * build with the version `0.0.0`, one made from source, always reads it.
 */
export type DeprecatedAlias = {
  readonly lastCanary: number;
  readonly variable: string;
};

/**
 * The environment variables that moved into `[node]` of `config.toml` (CFG-1b).
 * While a build reads one, a variable that the environment holds wins over the
 * file, and the Node logs one warning that names it. The `kind` says how the
 * Node reads the variable's text: an integer or a number; a boolean (`true`,
 * `false`, `yes`, `no`, `on`, `off`, `1`, `0`); text as given; or one of the
 * two fail-closed switches, where the exact word (`enabled`, `on`) turns the
 * mode on and anything else, empty included, turns it off.
 */
export type DeprecatedVariable = DeprecatedAlias & {
  readonly key: keyof NodeSettings;
  readonly kind: "boolean" | "enabled" | "integer" | "number" | "on" | "text";
};

/**
 * The first canary that carries these aliases, so the one canary that still
 * reads them. The newest published canary was 64 when this change landed on
 * its branch, and the next is 65. A build after it ignores the aliases. If
 * another canary ships first, move this number, and the launcher's copy, to
 * the first canary that ships the aliases.
 */
const LAST_CANARY = 65;

export const DEPRECATED_VARIABLES: readonly DeprecatedVariable[] = [
  {
    key: "autoResumeLimit",
    kind: "integer",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_AUTO_RESUME_LIMIT",
  },
  {
    key: "defaultAccountSessions",
    kind: "integer",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_DEFAULT_ACCOUNT_SESSIONS",
  },
  {
    key: "headlessApprovals",
    kind: "on",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_HEADLESS_APPROVALS",
  },
  {
    key: "headroomEnabled",
    kind: "boolean",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_HEADROOM_ENABLED",
  },
  {
    key: "hostAuthority",
    kind: "enabled",
    lastCanary: LAST_CANARY,
    variable: "MAIA_HOST_AUTHORITY",
  },
  {
    key: "maxActiveSessions",
    kind: "integer",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_MAX_ACTIVE_SESSIONS",
  },
  {
    key: "maxLoadPerCpu",
    kind: "number",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_MAX_LOAD_PER_CPU",
  },
  {
    key: "minDiskFreePercent",
    kind: "number",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_MIN_DISK_FREE_PERCENT",
  },
  {
    key: "minMemoryAvailablePercent",
    kind: "number",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT",
  },
  {
    key: "portRange",
    kind: "text",
    lastCanary: LAST_CANARY,
    variable: "MAIA_PORT_RANGE",
  },
  {
    key: "secretStore",
    kind: "text",
    lastCanary: LAST_CANARY,
    variable: "MAIA_SECRET_STORE",
  },
  {
    key: "turnAttachmentMaxBytes",
    kind: "integer",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_TURN_ATTACHMENT_MAX_BYTES",
  },
  {
    key: "turnAttachmentTypes",
    kind: "text",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_TURN_ATTACHMENT_TYPES",
  },
  {
    key: "warnMemoryAvailablePercent",
    kind: "number",
    lastCanary: LAST_CANARY,
    variable: "MAIA_NODE_WARN_MEMORY_AVAILABLE_PERCENT",
  },
];

/**
 * The launcher reads the compile cache switch before the bundle loads, so it
 * reads this alias, `MAIA_NODE_COMPILE_CACHE=0`, in plain code. It records its
 * last canary here, and a test keeps the launcher's copy equal.
 */
export const COMPILE_CACHE_ALIAS: DeprecatedAlias = {
  lastCanary: LAST_CANARY,
  variable: "MAIA_NODE_COMPILE_CACHE",
};
