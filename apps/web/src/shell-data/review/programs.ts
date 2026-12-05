import type {
  PrStatusResult,
  SessionDiffResult,
  SessionShowResult,
} from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { queueMessage } from "../../composer";
import {
  type Connection,
  type Fault,
  FAULT_MESSAGES,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type {
  CodeHostConnection,
  PrBadge,
  PullRequestRef,
  ReviewRead,
  SessionReview,
} from "../../preview-shell/review";

import { changesOf } from "./patch";

type PrStatus = PrStatusResult["statuses"][number];

/** Why the Node's last poll of a pull request failed, in words. */
const POLL_ERROR: Readonly<Record<NonNullable<PrStatus["pollError"]>, string>> =
  {
    ["not_found"]: "The code host no longer finds this pull request.",
    ["rate_limited"]:
      "The code host limits the Node's reads; it tries again later.",
    unauthorized:
      "The Node's code-host connection may not read this repository.",
    unavailable: "The code host did not answer the Node's last read.",
  };

/** Why the code host's read of a linked pull request failed, in words. */
const SUMMARY_ERROR: Readonly<
  Record<NonNullable<PrStatus["summaryError"]>, string>
> = {
  ["gh_missing"]: "This computer has no gh, so the Node cannot read it.",
  ["gh_signed_out"]:
    "gh on this computer is signed out; run gh auth login to read it.",
  ["host_authority_off"]:
    "This Node does not read GitHub through this computer's gh.",
  ["no_access"]: "gh on this computer may not read this repository.",
  ["rate_limited"]: "GitHub limits the Node's reads; it tries again later.",
  unavailable: "GitHub did not answer the Node's last read.",
};

/**
 * The page of a pull request. `pr.*` reads pull requests through a GitHub
 * connection, so this adapter builds its address there.
 */
const urlOf = (repository: string, number: number) =>
  `https://github.com/${repository}/pull/${String(number)}`;

/** The code host's read, its words when it failed, and the address it gave. */
const summaryOf = ({
  link,
  summary,
  summaryError,
}: PrStatus): Pick<PrBadge, "summary" | "summaryError" | "url"> => {
  const url = urlOf(link.repository, link.number);
  if (summaryError !== undefined)
    return { summaryError: SUMMARY_ERROR[summaryError], url };
  if (summary === undefined) return { url };
  const {
    observedAt: _observedAt,
    updatedAt: _updatedAt,
    url: read,
    ...rest
  } = summary;
  return { summary: rest, url: read };
};

/** One `pr.status` entry as the panes' badge. */
export const badgeOf = (status: PrStatus): PrBadge => {
  const { link, observation, pollError } = status;
  return {
    allowedAuthors: link.allowedAuthors,
    linkId: link.linkId,
    number: link.number,
    ...(observation === undefined ? {} : { observation }),
    ...(pollError === undefined ? {} : { pollError: POLL_ERROR[pollError] }),
    repository: link.repository,
    revision: link.revision,
    ...summaryOf(status),
    watching: link.watching,
  };
};

/** The pull requests linked to one Session (`pr.status`), oldest link first. */
export const readPullRequests = (
  sessionId: string,
): Effect.Effect<readonly PrBadge[], Fault, Connection> =>
  readNode((client, options) =>
    client.showPullRequestStatus({ sessionId }, options),
  ).pipe(Effect.map(({ statuses }) => statuses.map(badgeOf)));

/** The pull requests of the listed Sessions side by side; a failed read drops its own Session, never the rest. */
export const readRowPullRequests = (ids: readonly string[]) =>
  Effect.forEach(
    ids,
    (id) =>
      readPullRequests(id).pipe(
        Effect.map((prs) => [[id, prs] as const]),
        Effect.orElseSucceed(() => []),
      ),
    { concurrency: 4 },
  ).pipe(Effect.map((entries) => new Map(entries.flat())));

const settled = <TValue>(
  read: Effect.Effect<TValue, Fault, Connection>,
): Effect.Effect<ReviewRead<TValue>, never, Connection> =>
  read.pipe(
    Effect.match({
      onFailure: (fault): ReviewRead<TValue> => ({
        status: "failed",
        text: FAULT_MESSAGES[fault],
      }),
      onSuccess: (value): ReviewRead<TValue> => ({ status: "ready", value }),
    }),
  );

type Shown = ReviewRead<SessionShowResult>;

/** The review state from the three reads: a Session without a worktree has no changes or pull requests to show. */
const reviewOf = (
  shown: Shown,
  diff: ReviewRead<SessionDiffResult>,
  pullRequests: ReviewRead<readonly PrBadge[]>,
): SessionReview => {
  const session = shown.status === "ready" ? shown.value.session : undefined;
  if (session !== undefined && session.worktree === undefined)
    return { changes: { status: "none" }, pullRequests: { status: "none" } };
  return {
    changes:
      diff.status === "ready"
        ? {
            status: "ready",
            value: changesOf(diff.value, session?.worktree?.baseRef),
          }
        : diff,
    pullRequests,
  };
};

/**
 * Whether each Session the page read has a worktree of its own. A Session
 * gets its worktree when the Node creates it and never later, so one read of
 * the record settles it. The page asks for a diff or pull requests once the
 * record names a worktree, never before: the Node refuses a diff without one
 * (`configuration_invalid`, an HTTP 500 today).
 */
export type ReadingSessions = Ref.Ref<ReadonlyMap<string, boolean>>;

/** A fresh map for one page. */
export const makeReadingSessions = (): ReadingSessions =>
  Ref.makeUnsafe<ReadonlyMap<string, boolean>>(new Map());

const NOT_READ: ReviewRead<never> = { status: "none" };

/** Remembers whether the Session the Node showed has a worktree. */
const noteShown = (reading: ReadingSessions, { session }: SessionShowResult) =>
  Ref.update(
    reading,
    (known) =>
      new Map([...known, [session.id, session.worktree !== undefined]]),
  );

/**
 * Whether a Session has a worktree: what the page already knows, else one
 * `session.show`, remembered.
 */
export const codingOf = (
  sessionId: string,
  reading: ReadingSessions,
): Effect.Effect<boolean, Fault, Connection> =>
  Effect.gen(function* () {
    const known = (yield* Ref.get(reading)).get(sessionId);
    if (known !== undefined) return known;
    const shown = yield* readNode((client, o) =>
      client.showSession({ sessionId }, o),
    );
    yield* noteShown(reading, shown);
    return shown.session.worktree !== undefined;
  });

const readShown = (sessionId: string, reading: ReadingSessions) =>
  settled(
    readNode((client, o) => client.showSession({ sessionId }, o)).pipe(
      Effect.tap((shown) => noteShown(reading, shown)),
    ),
  );

const readCoding = (sessionId: string) =>
  Effect.all(
    [
      settled(readNode((client, o) => client.diffSession({ sessionId }, o))),
      settled(readPullRequests(sessionId)),
    ],
    { concurrency: "unbounded" },
  );

/**
 * One Session's review state: the record, its diff and its pull requests.
 * A Session the page knows has a worktree reads all three side by side; one
 * it does not know yet reads its record first, and one without a worktree
 * reads its record alone.
 */
export const readSessionReview = (
  sessionId: string,
  reading: ReadingSessions,
): Effect.Effect<SessionReview, never, Connection> =>
  Effect.gen(function* () {
    const known = (yield* Ref.get(reading)).get(sessionId);
    if (known === true) {
      const [shown, [diff, pullRequests]] = yield* Effect.all(
        [readShown(sessionId, reading), readCoding(sessionId)],
        { concurrency: "unbounded" },
      );
      return reviewOf(shown, diff, pullRequests);
    }
    const shown = yield* readShown(sessionId, reading);
    if (shown.status !== "ready")
      return { changes: shown, pullRequests: shown };
    const [diff, pullRequests] =
      shown.value.session.worktree === undefined
        ? [NOT_READ, NOT_READ]
        : yield* readCoding(sessionId);
    return reviewOf(shown, diff, pullRequests);
  });

/** The Node's code-host connections that may still read (`connection.github.show`). */
export const readConnections: Effect.Effect<
  readonly CodeHostConnection[],
  Fault,
  Connection
> = readNode((client, options) =>
  client.showGithubConnections({}, options),
).pipe(
  Effect.map(({ connections }) =>
    connections
      .filter(({ state }) => state === "active")
      .map(({ connectionId, name }) => ({ id: connectionId, name })),
  ),
);

/**
 * Sends one message to a Session (`turn.send`): it reads the Session's
 * revision first, so a turn that ended since the last poll never makes the
 * send a conflict.
 */
export const sendMessage = (
  sessionId: string,
  text: string,
): Effect.Effect<unknown, WriteFailure, Connection> =>
  readNode((client, options) =>
    client.showSession({ sessionId }, options),
  ).pipe(
    Effect.mapError((fault): WriteFailure => ({ text: FAULT_MESSAGES[fault] })),
    Effect.flatMap(({ session }) =>
      queueMessage({ revision: session.revision, sessionId, text }),
    ),
  );

/** Lets the Node watch a pull request and wake its Session, or stops it (`pr.watch`), bound to the link's revision. */
export const watchPullRequest = (pr: PrBadge, watching: boolean) =>
  writeNode((client, { commandId, options }) =>
    client.watchPullRequest(
      {
        allowedAuthors: [...pr.allowedAuthors],
        commandId,
        expectedRevision: pr.revision,
        linkId: pr.linkId,
        watching,
      },
      options,
    ),
  );

/** Links an existing pull request to a Session (`pr.link`): through a code-host connection, or the host's signed-in `gh` without one. */
export const linkPullRequest = (
  sessionId: string,
  connectionId: string | undefined,
  { number, repository }: PullRequestRef,
) =>
  writeNode((client, { commandId, options }) =>
    client.linkPullRequest(
      {
        commandId,
        ...(connectionId === undefined ? {} : { connectionId }),
        number,
        repository,
        sessionId,
      },
      options,
    ),
  );

/** Unlinks a pull request from its Session at the link's revision (`pr.unlink`). */
export const unlinkPullRequest = (pr: PrBadge) =>
  writeNode((client, { commandId, options }) =>
    client.unlinkPullRequest(
      { commandId, expectedRevision: pr.revision, linkId: pr.linkId },
      options,
    ),
  );
