import * as Schema from "effect/Schema";

import { recordedAtEffectSchema } from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

import {
  MAX_SOURCE_CONTROL_ACCOUNTS,
  MAX_SOURCE_CONTROL_PROVIDERS,
  MAX_SOURCE_CONTROL_REPOSITORIES,
  MAX_SOURCE_CONTROL_SCOPES,
} from "./policy.js";

const utf8 = new TextEncoder();

const boundedText = (maximumBytes: number, expected: string) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) =>
        value.length > 0 &&
        utf8.encode(value).byteLength <= maximumBytes &&
        !hasControlCharacter(value),
      { expected },
    ),
  );

/** The providers Maia reads. A new one is a new literal and a Node adapter; clients render the list as data. */
export const sourceControlProviderIdEffectSchema = Schema.Literals(["github"]);

/**
 * Where a supported provider stands on this Node: `ready` (its CLI is
 * installed and signed in), `tool_missing`, `signed_out`,
 * `host_authority_off` (the Node may not run the person's CLI),
 * `tool_outdated` (the CLI cannot report its sign-in) and `unavailable`
 * (the CLI did not answer in time).
 */
export const sourceControlStateEffectSchema = Schema.Literals([
  "ready",
  "tool_missing",
  "signed_out",
  "host_authority_off",
  "tool_outdated",
  "unavailable",
]);

const login = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}(?:\[bot\])?$/u),
);
const scope = Schema.String.check(Schema.isPattern(/^[a-z0-9:_-]{1,64}$/u));

/** One account the provider's CLI holds a sign-in for; never its token. */
const accountEffectSchema = Schema.Struct({
  /** The account the CLI uses on this host now. */
  active: Schema.Boolean,
  host: boundedText(255, "a host name of up to 255 bytes"),
  login,
  /** The token's scopes, when the CLI reports them. */
  scopes: Schema.Array(scope).check(
    Schema.isMaxLength(MAX_SOURCE_CONTROL_SCOPES),
  ),
});

/** The provider's CLI on the Node's host: its command and, when it answered, its version. */
const toolEffectSchema = Schema.Struct({
  command: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/u)),
  version: Schema.optional(
    Schema.String.check(Schema.isPattern(/^[0-9][0-9A-Za-z.+-]{0,63}$/u)),
  ),
});

const identity = {
  id: sourceControlProviderIdEffectSchema,
  label: boundedText(64, "a label of up to 64 bytes"),
};

const supportedEffectSchema = Schema.Struct({
  ...identity,
  accounts: Schema.Array(accountEffectSchema).check(
    Schema.isMaxLength(MAX_SOURCE_CONTROL_ACCOUNTS),
  ),
  /** The one command that fixes a state other than `ready`, when there is one. */
  command: Schema.optional(boundedText(255, "a command of up to 255 bytes")),
  /** What is missing and how to fix it, for a state other than `ready`. */
  reason: Schema.optional(boundedText(1024, "a sentence of up to 1024 bytes")),
  state: sourceControlStateEffectSchema,
  support: Schema.Literal("supported"),
  tool: toolEffectSchema,
});

/** A provider Maia names but does not read yet; clients show it as a muted note. */
const notSupportedEffectSchema = Schema.Struct({
  ...identity,
  support: Schema.Literal("not_supported"),
});

export const sourceControlProviderEffectSchema = Schema.Union([
  supportedEffectSchema,
  notSupportedEffectSchema,
]);

export const sourceControlStatusParametersEffectSchema = Schema.Record(
  Schema.String,
  Schema.Never,
);

export const sourceControlStatusResultEffectSchema = Schema.Struct({
  method: Schema.Literal("source-control.status"),
  /** When the Node asked each provider's CLI. */
  observedAt: recordedAtEffectSchema,
  providers: Schema.Array(sourceControlProviderEffectSchema).check(
    Schema.isMaxLength(MAX_SOURCE_CONTROL_PROVIDERS),
  ),
});

/**
 * Why a repository list is empty, or `ready` when the provider answered:
 * the status states a read can meet, and `rate_limited` while the
 * provider asks the CLI to wait.
 */
export const sourceControlListStateEffectSchema = Schema.Literals([
  "ready",
  "tool_missing",
  "signed_out",
  "host_authority_off",
  "rate_limited",
  "unavailable",
]);

/** One repository the provider answered, by `owner/name`; never a credential. */
export const sourceControlRepositoryEffectSchema = Schema.Struct({
  description: Schema.optional(
    boundedText(1024, "a description of up to 1024 bytes"),
  ),
  host: boundedText(255, "a host name of up to 255 bytes"),
  name: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/u),
  ),
  private: Schema.Boolean,
  /** When someone last pushed to it. */
  pushedAt: Schema.optional(recordedAtEffectSchema),
});

/**
 * Without `query`, the repositories the signed-in account owns, works on or
 * reaches through its organizations, the latest push first. With it, the
 * ones whose name matches; `owner/text` looks under that owner alone.
 */
export const sourceControlRepositoriesListParametersEffectSchema =
  Schema.Struct({
    query: Schema.optional(boundedText(256, "search text of up to 256 bytes")),
  });

/** A `ready` list holds repositories, any other state none; `limited` says more matched than it holds. */
export const sourceControlRepositoriesListResultEffectSchema = Schema.Struct({
  limited: Schema.Boolean,
  method: Schema.Literal("source-control.repositories.list"),
  provider: sourceControlProviderIdEffectSchema,
  repositories: Schema.Array(sourceControlRepositoryEffectSchema).check(
    Schema.isMaxLength(MAX_SOURCE_CONTROL_REPOSITORIES),
  ),
  state: sourceControlListStateEffectSchema,
}).check(
  Schema.makeFilter(
    ({ repositories, state }) => state === "ready" || repositories.length === 0,
    { expected: "no repositories unless the list is ready" },
  ),
);

export const sourceControlRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("source-control.status"),
    parameters: sourceControlStatusParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("source-control.repositories.list"),
    parameters: sourceControlRepositoriesListParametersEffectSchema,
  }),
]);

export const sourceControlResultEffectSchema = Schema.Union([
  sourceControlStatusResultEffectSchema,
  sourceControlRepositoriesListResultEffectSchema,
]);
