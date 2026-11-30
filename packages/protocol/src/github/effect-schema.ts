import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../envelope/effect-schema.js";

const MAX_GITHUB_ID = Number.MAX_SAFE_INTEGER;
const MAX_PULL_NUMBER = 1_000_000_000;
const MAX_PRIVATE_KEY_CHARS = 4096;
const MAX_PR_WEB_URL_CHARS = 2048;
/** The allow-list of comment authors holds at most this number of logins. */
const MAX_PR_ALLOWED_AUTHORS = 20;
/** A Session links at most this number of pull requests. */
export const MAX_PR_LINKS_PER_SESSION = 5;

/** A record's revision: the first is 1, and a change advances it by one. */
const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);

/** What a person calls a Connection, as the other Connections' names read. */
const connectionName = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u),
);

/** GitHub numbers the App and its installation; both are positive integers. */
const githubId = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_GITHUB_ID, minimum: 1 }),
);

/** `owner/name`; a name of `.` or `..` would climb out of the API path. */
const repository = Schema.String.check(
  Schema.isPattern(
    /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/u,
  ),
);

/** A GitHub login, case-insensitive: the Node keeps it in lower case. */
const login = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\[bot\])?$/u),
);
const allowedAuthors = Schema.Array(login).check(
  Schema.isMaxLength(MAX_PR_ALLOWED_AUTHORS),
  Schema.makeFilter(
    (value) =>
      new Set(value.map((author) => author.toLowerCase())).size ===
      value.length,
    { expected: "allowed authors without duplicates" },
  ),
);
const pullNumber = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_PULL_NUMBER, minimum: 1 }),
);

/**
 * The App's private key as GitHub issues it, a PEM block. It travels once, in
 * the create request; the Node keeps it in its secret store and never returns it.
 */
const privateKey = Schema.String.check(
  Schema.isBetweenLength(1, MAX_PRIVATE_KEY_CHARS),
  Schema.isPattern(
    /^-----BEGIN (?:RSA )?PRIVATE KEY-----[A-Za-z0-9+/=\s]+-----END (?:RSA )?PRIVATE KEY-----\s*$/u,
  ),
);

/** One GitHub App installation the Node reads with. It carries no key material. */
export const githubConnectionEffectSchema = Schema.Struct({
  appId: githubId,
  connectionId: id,
  createdAt: at,
  installationId: githubId,
  name: connectionName,
  revision,
  state: Schema.Literals(["active", "revoked"]),
  updatedAt: at,
});

/**
 * A Session's pull request. `watching` is the grant to wake the Session.
 * Without `connectionId` the Node reads it through the host's signed-in `gh`
 * CLI under host authority (D-461); with one, as that App installation.
 */
export const prLinkEffectSchema = Schema.Struct({
  allowedAuthors,
  connectionId: Schema.optional(id),
  createdAt: at,
  linkId: id,
  number: pullNumber,
  repository,
  revision,
  sessionId: id,
  updatedAt: at,
  watching: Schema.Boolean,
});

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * A pull request's address as the code host gave it, safe for a client to
 * open unchanged: absolute `https`, a plain host name with an optional port,
 * no credentials, printable ASCII without a space, at most 2048 characters.
 */
export const prWebUrlEffectSchema = Schema.String.check(
  Schema.isMaxLength(MAX_PR_WEB_URL_CHARS),
  Schema.isPattern(
    /^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d{1,5})?(?:[/?#][!-~]*)?$/u,
  ),
);

/** What the Node last read from GitHub for the pull request. */
const prObservation = Schema.Struct({
  checks: Schema.Struct({ failed: count, passed: count, pending: count }),
  headSha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40,64}$/u)),
  mergeable: Schema.Literals(["conflicting", "mergeable", "unknown"]),
  observedAt: at,
  state: Schema.Literals(["closed", "merged", "open"]),
  /** Absent when the reading predates the field or the host gave no address a client may open. */
  webUrl: Schema.optional(prWebUrlEffectSchema),
});

/** One link as `pr status` shows it: the last reading, why a poll failed, and the wakes by outcome. */
const prStatus = Schema.Struct({
  link: prLinkEffectSchema,
  observation: Schema.optional(prObservation),
  pollError: Schema.optional(
    Schema.Literals([
      "not_found",
      "rate_limited",
      "unauthorized",
      "unavailable",
    ]),
  ),
  wakes: Schema.Struct({
    /** Events sent to the Session in a turn. */
    delivered: count,
    /** Comments an allow-listed author did not write; they never wake the Session. */
    skipped: count,
  }),
});

export const connectionGithubCreateParametersEffectSchema = Schema.Struct({
  appId: githubId,
  commandId: id,
  installationId: githubId,
  name: connectionName,
  privateKey,
});
export const connectionGithubShowParametersEffectSchema = Schema.Struct({
  /** Omit to list every GitHub Connection, oldest first. */
  connectionId: Schema.optional(id),
});
export const connectionGithubRevokeParametersEffectSchema = Schema.Struct({
  commandId: id,
  connectionId: id,
  expectedRevision: revision,
});
export const prLinkParametersEffectSchema = Schema.Struct({
  commandId: id,
  /** Omit to read through the host's signed-in `gh` CLI (D-461). */
  connectionId: Schema.optional(id),
  number: pullNumber,
  repository,
  sessionId: id,
});
export const prStatusParametersEffectSchema = Schema.Struct({
  sessionId: id,
});
export const prWatchParametersEffectSchema = Schema.Struct({
  allowedAuthors,
  commandId: id,
  expectedRevision: revision,
  linkId: id,
  watching: Schema.Boolean,
});

const mutation = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
};
const connectionCreation = Schema.Struct({
  ...mutation,
  connection: githubConnectionEffectSchema,
  /** What this call did with the key it carried: `stored` it, or `kept` the key an earlier call stored. Never the key itself. */
  keyCustody: Schema.Literals(["kept", "stored"]),
  method: Schema.Literal("connection.github.create"),
});
const connectionRevocation = Schema.Struct({
  ...mutation,
  connection: githubConnectionEffectSchema,
  expectedRevision: revision,
  method: Schema.Literal("connection.github.revoke"),
});
const linking = Schema.Struct({
  ...mutation,
  link: prLinkEffectSchema,
  method: Schema.Literal("pr.link"),
});
const watching = Schema.Struct({
  ...mutation,
  expectedRevision: revision,
  link: prLinkEffectSchema,
  method: Schema.Literal("pr.watch"),
});

const receiptMatches = (value: {
  readonly commandId: string;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly target: {
    readonly id: string;
    readonly revision: string;
    readonly type: string;
  };
}): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === value.target.type &&
  value.receipt.target.id === value.target.id &&
  value.receipt.aggregateRevision === value.target.revision;
const advancedByOne = (value: {
  readonly expectedRevision: string;
  readonly target: { readonly revision: string };
}): boolean =>
  BigInt(value.target.revision) === BigInt(value.expectedRevision) + 1n;

const connectionTarget = (value: {
  readonly connection: typeof githubConnectionEffectSchema.Type;
}) => ({
  id: value.connection.connectionId,
  revision: value.connection.revision,
  type: "github-connection",
});
const linkTarget = (value: {
  readonly link: typeof prLinkEffectSchema.Type;
}) => ({
  id: value.link.linkId,
  revision: value.link.revision,
  type: "pr-link",
});

export const connectionGithubCreateResultEffectSchema =
  connectionCreation.check(
    Schema.makeFilter(
      (value) =>
        receiptMatches({ ...value, target: connectionTarget(value) }) &&
        value.connection.revision === "1" &&
        value.connection.state === "active",
    ),
  );
export const connectionGithubRevokeResultEffectSchema =
  connectionRevocation.check(
    Schema.makeFilter((value) => {
      const target = connectionTarget(value);
      return (
        receiptMatches({ ...value, target }) &&
        advancedByOne({ ...value, target }) &&
        value.connection.state === "revoked"
      );
    }),
  );
export const connectionGithubShowResultEffectSchema = Schema.Struct({
  connections: Schema.Array(githubConnectionEffectSchema).check(
    Schema.isMaxLength(100),
    Schema.makeFilter(
      (value) =>
        new Set(value.map((item) => item.connectionId)).size === value.length,
    ),
  ),
  method: Schema.Literal("connection.github.show"),
});
export const prLinkResultEffectSchema = linking.check(
  Schema.makeFilter(
    (value) =>
      receiptMatches({ ...value, target: linkTarget(value) }) &&
      value.link.revision === "1" &&
      !value.link.watching,
  ),
);
export const prWatchResultEffectSchema = watching.check(
  Schema.makeFilter((value) => {
    const target = linkTarget(value);
    return (
      receiptMatches({ ...value, target }) &&
      advancedByOne({ ...value, target })
    );
  }),
);
export const prStatusResultEffectSchema = Schema.Struct({
  method: Schema.Literal("pr.status"),
  sessionId: id,
  statuses: Schema.Array(prStatus).check(
    Schema.isMaxLength(MAX_PR_LINKS_PER_SESSION),
  ),
}).check(
  Schema.makeFilter((value) =>
    value.statuses.every((status) => status.link.sessionId === value.sessionId),
  ),
);

export const githubRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("connection.github.create"),
    parameters: connectionGithubCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.github.show"),
    parameters: connectionGithubShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.github.revoke"),
    parameters: connectionGithubRevokeParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("pr.link"),
    parameters: prLinkParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("pr.status"),
    parameters: prStatusParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("pr.watch"),
    parameters: prWatchParametersEffectSchema,
  }),
]);
export const githubResultEffectSchema = Schema.Union([
  connectionGithubCreateResultEffectSchema,
  connectionGithubShowResultEffectSchema,
  connectionGithubRevokeResultEffectSchema,
  prLinkResultEffectSchema,
  prStatusResultEffectSchema,
  prWatchResultEffectSchema,
]);
