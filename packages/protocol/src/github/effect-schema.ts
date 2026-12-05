import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../envelope/effect-schema.js";

const PULL_REQUEST_URL =
  /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/pull\/([1-9]\d{0,9})(?:[/?#][!-~]*)?$/u;

/**
 * The repository (`owner/name`) and number a pull request's address on
 * github.com names (`https://github.com/<owner>/<name>/pull/<number>`,
 * optionally followed by a tab, a query or a fragment), or nothing for any
 * other text. The caller checks both against the rules `pr link` applies.
 */
export const pullRequestOfUrl = (
  url: string,
): undefined | { readonly number: number; readonly repository: string } => {
  const [, repository, number] = PULL_REQUEST_URL.exec(url) ?? [];
  return repository === undefined || number === undefined
    ? undefined
    : { number: Number(number), repository };
};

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
 * `unlinkedAt` marks a link `pr unlink` ended: the Node no longer shows,
 * reads or watches it, and the Session may link the pull request again.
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
  unlinkedAt: Schema.optional(at),
  updatedAt: at,
  watching: Schema.Boolean,
});

/**
 * A pull request's address on github.com, as a browser shows it:
 * `https://github.com/<owner>/<name>/pull/<number>`, optionally followed by a
 * tab (`/files`), a query or a fragment. The Node reads github.com alone
 * (D-461), so this schema refuses an address on another host.
 */
export const prUrlEffectSchema = Schema.String.check(
  Schema.isMaxLength(MAX_PR_WEB_URL_CHARS),
  Schema.makeFilter(
    (value) => {
      const parts = pullRequestOfUrl(value);
      return (
        parts !== undefined &&
        Schema.is(repository)(parts.repository) &&
        Schema.is(pullNumber)(parts.number)
      );
    },
    { expected: "a pull request address on github.com" },
  ),
);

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

const MAX_PR_TITLE_BYTES = 1024;
const utf8 = new TextEncoder();

/**
 * The pull request as the Workspace's code host read gives it
 * (`workspace.code-host.pull-requests.list`, the same fields): its title,
 * state, draft mark, the head commit's checks rolled up, the review decision
 * and whether it merges cleanly, absent while GitHub has not computed it.
 * The Node reads it through the host's `gh`, behind the same cache, whether or
 * not it watches the link.
 */
const prSummary = Schema.Struct({
  checks: Schema.optional(Schema.Literals(["failing", "passing", "pending"])),
  draft: Schema.Boolean,
  mergeable: Schema.optional(Schema.Literals(["conflicting", "mergeable"])),
  observedAt: at,
  review: Schema.optional(
    Schema.Literals(["approved", "changes_requested", "review_required"]),
  ),
  state: Schema.Literals(["closed", "merged", "open"]),
  title: Schema.String.check(
    Schema.makeFilter(
      (value) =>
        value.length > 0 && utf8.encode(value).byteLength <= MAX_PR_TITLE_BYTES,
      { expected: "a title of up to 1024 bytes" },
    ),
  ),
  updatedAt: at,
  url: prWebUrlEffectSchema,
});

/**
 * Why the Node could not read the pull request's summary: the same reasons
 * the Workspace's code host read gives (`gh_missing`, `gh_signed_out`,
 * `host_authority_off`, `no_access`, `rate_limited`, `unavailable`).
 */
const prSummaryError = Schema.Literals([
  "gh_missing",
  "gh_signed_out",
  "host_authority_off",
  "no_access",
  "rate_limited",
  "unavailable",
]);

/** One link as `pr status` shows it: the pull request, the last poll's reading, why a poll failed, and the wakes by outcome. */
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
  /** Absent for a link read through a GitHub App Connection, and when the read failed (`summaryError`). */
  summary: Schema.optional(prSummary),
  summaryError: Schema.optional(prSummaryError),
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
/**
 * The pull request by its repository and number, or by its address on
 * github.com (`url`), never both: one object, so a Session's tool takes it
 * as its input schema.
 */
export const prLinkParametersEffectSchema = Schema.Struct({
  commandId: id,
  /** Omit to read through the host's signed-in `gh` CLI (D-461). */
  connectionId: Schema.optional(id),
  number: Schema.optional(pullNumber),
  repository: Schema.optional(repository),
  sessionId: id,
  url: Schema.optional(prUrlEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.url === undefined
        ? value.repository !== undefined && value.number !== undefined
        : value.repository === undefined && value.number === undefined,
    { expected: "a url, or a repository and a number" },
  ),
);
export const prUnlinkParametersEffectSchema = Schema.Struct({
  commandId: id,
  expectedRevision: revision,
  linkId: id,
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
const unlinking = Schema.Struct({
  ...mutation,
  expectedRevision: revision,
  link: prLinkEffectSchema,
  method: Schema.Literal("pr.unlink"),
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
      !value.link.watching &&
      value.link.unlinkedAt === undefined,
  ),
);
/** An unlinked pull request is no longer watched. */
export const prUnlinkResultEffectSchema = unlinking.check(
  Schema.makeFilter((value) => {
    const target = linkTarget(value);
    return (
      receiptMatches({ ...value, target }) &&
      advancedByOne({ ...value, target }) &&
      value.link.unlinkedAt !== undefined &&
      !value.link.watching
    );
  }),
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
    value.statuses.every(
      (status) =>
        status.link.sessionId === value.sessionId &&
        status.link.unlinkedAt === undefined &&
        !(status.summary !== undefined && status.summaryError !== undefined),
    ),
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
    method: Schema.Literal("pr.unlink"),
    parameters: prUnlinkParametersEffectSchema,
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
  prUnlinkResultEffectSchema,
  prWatchResultEffectSchema,
]);
