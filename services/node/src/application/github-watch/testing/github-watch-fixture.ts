import { Effect } from "effect";
import { TestClock } from "effect/testing";

import {
  type GithubClient,
  type PrWake,
  startPrWatcher,
} from "../../../github/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import type { sessionPrincipalFixture } from "../../testing/session-principal.js";
import { makePrWake } from "../github-watch.js";

export const OPERATOR = "actor_local_user";
const HEAD = "0123456789abcdef0123456789abcdef01234567";

export type Fixture = Effect.Success<typeof sessionPrincipalFixture>;
type PrReading = Effect.Success<ReturnType<GithubClient["readPullRequest"]>>;
type TurnServices = Effect.Success<ReturnType<Fixture["turnsOn"]>>;

/** A code host whose one pull request reads as `reading`; a test changes it between polls. */
export const makeFakeCodeHost = () => {
  const host: { reading: PrReading } = {
    reading: {
      checkRuns: [],
      comments: [],
      headSha: HEAD,
      mergeable: true,
      reviews: [],
      state: "open",
    },
  };
  const reader: GithubClient = {
    readPullRequest: () => Effect.sync(() => host.reading),
  };
  return { host, reader };
};
type FakeCodeHost = ReturnType<typeof makeFakeCodeHost>;

/** Every check run at the head finished, and each passed or a skip ended it. */
export const allPassed = ({ host }: FakeCodeHost) => {
  host.reading = {
    ...host.reading,
    checkRuns: [
      { conclusion: "success", id: 11, name: "build", status: "completed" },
      { conclusion: "skipped", id: 12, name: "lint", status: "completed" },
    ],
  };
};

/** A Session the operator created and never started: idle, with no turn. */
export const idleSession = (node: Fixture) =>
  Effect.gen(function* () {
    const connectionId = yield* node.connection(4);
    const created = yield* node.operator({
      method: "session.create",
      parameters: {
        commandId: "command_create",
        connectionId,
        expectedRevision: "0",
        workspaceId: node.workspaceId,
      },
    });
    if (created.method !== "session.create")
      return yield* Effect.die("Expected a created Session.");
    return created.session.id;
  });

/** Links pull request 7 to the Session with no Connection, so the host reader reads it, and watches it. */
export const watchPull = (
  database: NodeDatabaseResource,
  sessionId: string,
  allowedAuthors: readonly string[] = [],
) =>
  Effect.gen(function* () {
    const linked = yield* database.executeGithubRequest(OPERATOR, {
      method: "pr.link",
      parameters: {
        commandId: "command_link",
        number: 7,
        repository: "example-org/example-repo",
        sessionId,
      },
    });
    if (linked.method !== "pr.link") return yield* Effect.die("No link.");
    yield* database.executeGithubRequest(OPERATOR, {
      method: "pr.watch",
      parameters: {
        allowedAuthors,
        commandId: "command_watch",
        expectedRevision: "1",
        linkId: linked.link.linkId,
        watching: true,
      },
    });
  });

/** The watcher's parts: the Node's database, the code host it reads, and how it wakes a Session through the turn services. */
type WatchParts = {
  readonly codeHost: FakeCodeHost;
  readonly database: NodeDatabaseResource;
  readonly wakeWith?: (turns: TurnServices) => PrWake;
};

/**
 * Starts the Node's watcher in the caller's scope, waking through the real
 * turn path. It polls at once, then at each minute of the test clock.
 */
export const watchOn = (node: Fixture, parts: WatchParts) =>
  Effect.gen(function* () {
    const { codeHost, database, wakeWith = makePrWake } = parts;
    const turns = yield* node.turnsOn(database);
    yield* startPrWatcher({
      host: codeHost.reader,
      store: database,
      wake: wakeWith(turns),
    });
    yield* TestClock.adjust("1 second");
  });

/** Lets the clock reach the watcher's next poll. */
export const nextPoll = TestClock.adjust("1 minute");

/** The text of every turn the Session holds or ran, oldest first. */
export const turnTexts = (raw: Fixture["raw"], sessionId: string) =>
  raw
    .prepare(
      "SELECT input_text AS input FROM session_turns WHERE session_id = ? ORDER BY rowid",
    )
    .all(sessionId)
    .map((row) => String(row.input));

/** Turn services whose queue refuses each turn after any resume or start the send ran, as a Node stopping between the two would leave it. */
export const refusingAfterResume = (turns: TurnServices): PrWake =>
  makePrWake({
    ...turns,
    database: {
      ...turns.database,
      checkTurnSend: () =>
        Effect.fail(
          makeNodeRuntimeError("storage_failed", "The Node is stopping."),
        ),
    },
  });

/** The operator stops the Session at its revision now. */
export const stopSession = (
  node: Fixture,
  sessionId: string,
  commandId: string,
) =>
  Effect.gen(function* () {
    const { session } = yield* node.database.showSession(sessionId);
    yield* node.operator({
      method: "session.stop",
      parameters: {
        commandId,
        expectedRevision: session.revision,
        sessionId,
      },
    });
  });

/** A wake the turn path cannot queue yet, as while the Node stops. */
const refuseForNow: PrWake = () =>
  Effect.fail(makeNodeRuntimeError("storage_failed", "The Node is stopping."));
export const unqueued = (): PrWake => refuseForNow;
