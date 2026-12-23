import { MAX_INBOX_PAGE_SIZE, type TurnShowResult } from "@maiaos/sdk";
import { type EveryPage, readEveryPage } from "@maiaos/sdk/browser/effect";
import { Clock, Effect, Option, Ref } from "effect";

import { type Fault, readNode } from "../../connection";
import { listProjects } from "../../projects";
import type { SessionEntry } from "../../session-state";
import { listProjectSessions } from "../../sessions";
import {
  type HeldHistories,
  makeHeldHistories,
  readStream,
} from "../../stream";
import { readUsage } from "../../usage";
import { gatewaysOf, type ModelLists } from "../catalog";
import type { GoalThread, ProjectBoard } from "../goals";
import { readApprovalHistory } from "../requests";
import type { TurnWords } from "../rows";
import { resultLineOf, showsLatestAnswer, viewStatusOf } from "../rows";

import type {
  LiveContainer,
  LiveMore,
  LiveSnapshot,
  LiveTranscript,
} from "./snapshot";

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;

/** A list's read that a busy Node turned away (`busy`): the snapshot keeps the list's last answer. */
const HELD = "held" as const;

/**
 * A list the Node may refuse, fail or not offer: its answer; `HELD` while a
 * busy Node turns the read away; absent on any other fault, so a failed or
 * unanswered refresh never holds stale cached rows.
 */
const optional = <TValue, TContext>(
  read: Effect.Effect<TValue, Fault, TContext>,
) =>
  read.pipe(
    Effect.catch((error) =>
      Effect.succeed(error === "busy" ? HELD : undefined),
    ),
  );

/** Whether a failed refresh marks the Node unreachable over a held reading (`failed` or `offline`, never `busy`). */
export const isUnreachableRefresh = (fault?: Fault): boolean =>
  fault !== undefined && fault !== "busy";

/** A list's answer, or none when its read failed or the Node refused it. */
const answeredOf = <TValue>(read: TValue | typeof HELD | undefined) =>
  read === HELD ? undefined : read;

/** A list's part of the snapshot from its answer; `HELD` and absent pass through. */
const partOf = <TValue, TPart>(
  read: TValue | typeof HELD | undefined,
  part: (value: TValue) => TPart,
): TPart | typeof HELD | undefined => {
  if (read === HELD) return HELD;
  return read === undefined ? undefined : part(read);
};

/** A page as `readEveryPage` takes it: the rows, and the cursor of the next page when the Node names one. */
const pageOf = <TItem>({
  items,
  nextCursor,
}: {
  readonly items: readonly TItem[];
  readonly nextCursor?: string;
}) => ({ items, ...(nextCursor === undefined ? {} : { nextCursor }) });

/** The cursor field of a page request: none for the first page. */
const after = (afterCursor: string | undefined) =>
  afterCursor === undefined ? {} : { afterCursor };

/** The lists of the reads as one, holding more when any of them does. */
const joined = <TItem>(
  lists: readonly EveryPage<TItem>[],
): EveryPage<TItem> => ({
  items: lists.flatMap(({ items }) => items),
  more: lists.some(({ more }) => more),
});

/** The Agents of the Projects: every page of each Project's list. */
const listAgents = (projectIds: readonly string[]) =>
  Effect.forEach(
    projectIds,
    (projectId) =>
      readEveryPage((afterCursor) =>
        readNode((client, options) =>
          client.listAgents(
            { ...after(afterCursor), limit: PAGE_SIZE, projectId },
            options,
          ),
        ).pipe(Effect.map(pageOf)),
      ),
    { concurrency: 4 },
  ).pipe(Effect.map(joined));

/**
 * The Routines of the Projects: every page of each Project's list
 * (`routine.list` with its Project), so each Project's count is its own and
 * a crowded Project never caps another's. The Projects whose list runs past
 * the pages read come back with them. The page's read gate caps the reads
 * that wait on the Node at once.
 */
const listRoutines = (projectIds: readonly string[]) =>
  Effect.forEach(
    projectIds,
    (projectId) =>
      readEveryPage((afterCursor) =>
        readNode((client, options) =>
          client.listRoutines(
            { ...after(afterCursor), limit: PAGE_SIZE, projectId },
            options,
          ),
        ).pipe(Effect.map(pageOf)),
      ).pipe(Effect.map((list) => ({ ...list, projectId }))),
    { concurrency: 4 },
  ).pipe(
    Effect.map((lists) => ({
      items: lists.flatMap(({ items }) => items),
      past: new Set(
        lists.filter(({ more }) => more).map(({ projectId }) => projectId),
      ),
    })),
  );

/** The names of the MCP servers the Node registered (`mcp.servers.list`), which a new Session may start with. */
const listMcpServers = readNode((client, options) =>
  client.listMcpServers({}, options),
).pipe(Effect.map(({ items }) => items.map(({ name }) => name)));

/** The person's open Inbox items (`inbox.list`): the newest page the Node serves. */
const listInbox = readNode((client, options) =>
  client.listInbox({ limit: MAX_INBOX_PAGE_SIZE, state: "open" }, options),
).pipe(Effect.map(({ items }) => items));

/** The newest page of every Routine's fires (`routine.runs`): each Routine's last run, when it ran within the page. */
const listRuns = readNode((client, options) =>
  client.listRoutineRuns({ limit: PAGE_SIZE }, options),
).pipe(Effect.map(({ items }) => items));

/** The largest page of Workspace → Project rows the Node serves (`container.index.list`). */
const INDEX_PAGE_ROWS = 500;

/**
 * The Node's Workspaces (the protocol's containers) with the Projects each
 * groups: every page. A page ends after a row, so a Workspace's Projects can
 * go on in the next page's first entry; the entries of one Workspace join.
 */
export const listContainers = readEveryPage((afterCursor) =>
  readNode((client, options) =>
    client.listContainerIndex(
      { ...after(afterCursor), limit: INDEX_PAGE_ROWS },
      options,
    ),
  ).pipe(Effect.map(pageOf)),
).pipe(
  Effect.map(({ items }): readonly LiveContainer[] =>
    [...Map.groupBy(items, ({ container }) => container.id)].map(
      ([id, entries]) => ({
        id,
        name: entries[0]?.container.name ?? id,
        projectIds: entries.flatMap(({ projects }) =>
          projects.map((project) => project.id),
        ),
      }),
    ),
  ),
);

/** The tasks of one Workspace's board: every page, oldest first. */
const listTasks = (workspaceId: string) =>
  readEveryPage((afterCursor) =>
    readNode((client, options) =>
      client.listBoardTasks(
        { ...after(afterCursor), limit: PAGE_SIZE, workspaceId },
        options,
      ),
    ).pipe(Effect.map(pageOf)),
  ).pipe(Effect.map(({ items }) => items));

/** The Workspaces of one Project: every page (`workspace.list`). */
const listWorkspaces = (projectId: string) =>
  readEveryPage((afterCursor) =>
    readNode((client, options) =>
      client.listWorkspaces(
        { ...after(afterCursor), limit: PAGE_SIZE, projectId },
        options,
      ),
    ).pipe(Effect.map(pageOf)),
  ).pipe(Effect.map(({ items }) => items));

/**
 * The goal board of every Project: the tasks of each of its Workspaces'
 * boards. A refusal of any read fails the whole, so the goals show none
 * rather than part of a board.
 */
const listBoards = (projectIds: readonly string[]) =>
  Effect.forEach(projectIds, listWorkspaces, { concurrency: 4 }).pipe(
    Effect.map((pages) => pages.flat()),
    Effect.flatMap((workspaces) =>
      Effect.forEach(
        workspaces,
        ({ id, projectId }) =>
          listTasks(id).pipe(
            Effect.map((tasks): ProjectBoard => ({
              projectId,
              tasks,
              workspaceId: id,
            })),
          ),
        { concurrency: 4 },
      ),
    ),
  );

/** The first line of each completed turn's answer, by turn id: a completed turn never changes, so the page reads it once. */
export type ResultCache = Ref.Ref<ReadonlyMap<string, TurnWords>>;

/**
 * What the page reads once and keeps: the DONE answers, the models each
 * gateway lists, the transcripts it read, and the last transcript the Node
 * gave whole, which a busy read shows again.
 */
export type ReadCache = {
  readonly histories: HeldHistories;
  readonly models: Ref.Ref<ModelLists>;
  /** The snapshot's lists as the Node last answered each (`listedParts`), until a sign-out (`snapshotOf`). */
  readonly parts: Ref.Ref<HeldParts>;
  readonly results: ResultCache;
  readonly shown: Ref.Ref<Option.Option<ReadTranscript>>;
};

/** A fresh cache for one page's reads. */
export const makeReadCache = (): ReadCache => ({
  histories: makeHeldHistories(),
  models: Ref.makeUnsafe<ModelLists>(new Map()),
  parts: Ref.makeUnsafe<HeldParts>({}),
  results: Ref.makeUnsafe<ReadonlyMap<string, TurnWords>>(new Map()),
  shown: Ref.makeUnsafe(Option.none<ReadTranscript>()),
});

/** One gateway's model ids; none when the Node refuses or the gateway does not answer. */
const readModels = (connectionId: string) =>
  readNode((client, options) =>
    client.listConnectionModels({ connectionId }, options),
  ).pipe(
    Effect.map(({ models }) => [
      [connectionId, models.map(({ id }) => id)] as const,
    ]),
    Effect.orElseSucceed(() => []),
  );

/**
 * The models of each gateway account, read once per page: the Node asks the
 * gateway itself each time, so the page does not repeat it every snapshot.
 * The picker reads the vendor accounts' lists itself.
 */
const readModelLists = (
  cache: ReadCache["models"],
  connectionIds: readonly string[],
) =>
  Effect.gen(function* () {
    const known = yield* Ref.get(cache);
    const wanted = connectionIds.filter((id) => !known.has(id));
    const read = yield* Effect.forEach(wanted, readModels, { concurrency: 4 });
    yield* Ref.update(cache, (before) => new Map([...before, ...read.flat()]));
    return yield* Ref.get(cache);
  });

/**
 * The turns the cache lacks whose words the page shows: a completed one's
 * answer on a done or idle row, and a failed one's reason in the Failed
 * notice.
 */
const wantedTurns = (
  entries: readonly SessionEntry[],
  known: ReadonlyMap<string, TurnWords>,
) =>
  entries.flatMap((entry) => {
    const { latestTurnId, latestTurnState } = entry.session;
    const shown =
      latestTurnState === "failed" ||
      (latestTurnState === "completed" &&
        showsLatestAnswer(viewStatusOf(entry)));
    return latestTurnId !== undefined && shown && !known.has(latestTurnId)
      ? [latestTurnId]
      : [];
  });

/** What a settled turn says (`turn.show`): its answer's first line, or the code and words of its failure. */
const wordsOf = (turn: TurnShowResult["turn"]): TurnWords => {
  if ("responseText" in turn) return resultLineOf(turn.responseText);
  const failure = "failure" in turn ? turn.failure : undefined;
  return failure === undefined
    ? ""
    : { code: failure.code, message: failure.message };
};

/** One turn's words (`wordsOf`); none when the Node refuses the read. */
const readResult = (turnId: string) =>
  readNode((client, options) => client.showTurn({ turnId }, options)).pipe(
    Effect.map(({ turn }) => [[turnId, wordsOf(turn)] as const]),
    Effect.orElseSucceed(() => []),
  );

/** The answers of the done and idle rows, read once per completed turn into the cache. */
const readResults = (cache: ResultCache, entries: readonly SessionEntry[]) =>
  Effect.gen(function* () {
    const wanted = wantedTurns(entries, yield* Ref.get(cache));
    const read = yield* Effect.forEach(wanted, readResult, { concurrency: 4 });
    yield* Ref.update(cache, (before) => new Map([...before, ...read.flat()]));
    return yield* Ref.get(cache);
  });

/** The Sessions of the Projects `ids`, and the parts the Node may refuse on their own. */
const readParts = (ids: readonly string[]) =>
  Effect.all(
    {
      agents: optional(listAgents(ids)),
      boards: optional(listBoards(ids)),
      inbox: optional(listInbox),
      mcpServers: optional(listMcpServers),
      routines: optional(listRoutines(ids)),
      runs: optional(listRuns),
      sessions: listProjectSessions(ids),
      usage: optional(readUsage),
    },
    { concurrency: 4 },
  );

/** Which lists hold more than the page read (`MAX_LIST_PAGES`): a view says "1000+", never a capped count. */
const moreOf = (
  sessions: ReadonlySet<string>,
  agents: EveryPage<unknown> | undefined,
  routines: ReadonlySet<string> | undefined,
): LiveMore | undefined => {
  const routinesPast = (routines?.size ?? 0) > 0 ? routines : undefined;
  return sessions.size === 0 &&
    agents?.more !== true &&
    routinesPast === undefined
    ? undefined
    : {
        ...(agents?.more === true ? { agents: true } : {}),
        ...(routinesPast === undefined ? {} : { routines: routinesPast }),
        ...(sessions.size === 0 ? {} : { sessions }),
      };
};

/** The snapshot's parts from the lists: each absent when the Node refused it, `HELD` when its read failed for a moment. */
const listedParts = (ids: readonly string[]) =>
  readParts(ids).pipe(
    Effect.map(({ agents, routines, sessions, usage, ...rest }) => ({
      ...rest,
      agents: partOf(agents, ({ items }) => items),
      byProject: sessions.byProject,
      more: moreOf(
        sessions.more,
        answeredOf(agents),
        answeredOf(routines)?.past,
      ),
      routines: partOf(routines, ({ items }) => items),
      usage: partOf(usage, ({ results }) => results),
    })),
  );

/** The lists of one snapshot, each its answer, absent, or `HELD`. */
type Lists = Omit<
  Effect.Success<ReturnType<typeof listedParts>>,
  "byProject" | "more"
> & {
  readonly containers?: readonly LiveContainer[] | typeof HELD;
};

/** The lists as the snapshot shows them: each its last answer, or absent. */
type HeldParts = {
  readonly [K in keyof Lists]?: Exclude<Lists[K], typeof HELD>;
};

/** A list's new answer, or its last one while its read fails for a moment. */
const kept = <TValue>(
  fresh: TValue | typeof HELD | undefined,
  last: TValue | undefined,
) => (fresh === HELD ? last : fresh);

/** Each list's new answer; its last one while its read fails for a moment; absent once the Node refuses it. */
const keptOf = (
  lists: Omit<Lists, "containers">,
  containers: Lists["containers"],
  last: HeldParts,
): HeldParts => ({
  agents: kept(lists.agents, last.agents),
  boards: kept(lists.boards, last.boards),
  containers: kept(containers, last.containers),
  inbox: kept(lists.inbox, last.inbox),
  mcpServers: kept(lists.mcpServers, last.mcpServers),
  routines: kept(lists.routines, last.routines),
  runs: kept(lists.runs, last.runs),
  usage: kept(lists.usage, last.usage),
});

const readFirstWave = Effect.all([listProjects, optional(listContainers)], {
  concurrency: 2,
});

/**
 * One read of everything the shell shows from the Node: its Projects and
 * their Sessions (a failure fails the read, so the page keeps its last
 * answer), and the Agents, Routines, usage, goal boards, gateway models and
 * DONE results, each of which the Node may refuse or fail on its own without
 * hiding the rest. Such a list keeps its last answer while its read fails
 * for a moment (offline or busy), so one list that did not answer never
 * empties a page; a refusal drops it, so a list a person may no longer read
 * goes.
 */
export const readSnapshot = (cache: ReadCache) =>
  Effect.gen(function* () {
    const [projects, containers] = yield* readFirstWave;
    const { byProject, more, ...lists } = yield* listedParts(
      projects.map(({ id }) => id),
    );
    const held = yield* Ref.updateAndGet(cache.parts, (last) =>
      keptOf(lists, containers, last),
    );
    const results = yield* readResults(
      cache.results,
      [...byProject.values()].flat(),
    );
    const models = yield* readModelLists(cache.models, gatewaysOf(held.usage));
    const readAt = yield* Clock.currentTimeMillis;
    return {
      ...held,
      byProject,
      ...(more === undefined ? {} : { more }),
      models,
      projects,
      readAt,
      results,
    } satisfies LiveSnapshot;
  });

/**
 * The shell's snapshot read: the Node's snapshot while signed in. Signed
 * out, nothing, once it forgets the lists it held, so no list one sign-in
 * read shows under the next.
 */
export const snapshotOf = (cache: ReadCache, signedIn: boolean) =>
  signedIn
    ? readSnapshot(cache).pipe(Effect.map(Option.some))
    : Ref.set(cache.parts, {}).pipe(Effect.as(Option.none()));

/** One goal's task with its whole text, outcome and first page of its thread (`board.task.show`). */
export const readGoalThread = (taskId: string) =>
  readNode((client, options) => client.showBoardTask({ taskId }, options)).pipe(
    Effect.map(({ activity, messages, task }): GoalThread => ({
      activity,
      messages,
      task,
    })),
  );

/**
 * A transcript as the page read it: the messages, and why the Node gave none
 * (`fault`) so a view says the read failed instead of showing an empty
 * Session, and the count of older messages a "Load earlier" control offers.
 */
export type ReadTranscript = LiveTranscript & {
  readonly earlier?: number;
};

/**
 * What a busy read leaves the page: the transcript it shows, marked busy so
 * the view says "Refreshing…", or an empty one marked busy before any.
 */
export const heldThroughBusy = (
  held: ReadTranscript | undefined,
  sessionId: string,
): ReadTranscript =>
  held?.sessionId === sessionId
    ? { ...held, fault: "busy" }
    : {
        fault: "busy",
        messages: [],
        notYetRead: true,
        running: false,
        sessionId,
      };

/**
 * The transcripts the shell assembles from the one the centre shows: the
 * last read, or, while the first read of a Session with a history is on its
 * way, an empty one marked not yet read. So a page never says "no messages"
 * before the Node said so.
 */
export const shownTranscripts = (
  shown: LiveTranscript | undefined,
  transcriptId: string | undefined,
  history: boolean,
): readonly LiveTranscript[] => {
  if (shown !== undefined && shown.sessionId === transcriptId) return [shown];
  return transcriptId === undefined || !history
    ? []
    : [
        {
          messages: [],
          notYetRead: true,
          running: false,
          sessionId: transcriptId,
        },
      ];
};

/**
 * A Session's stream read beside its approval history (`approval.list`),
 * which a Session with no history yet has none of.
 */
const withApprovals = <TStream, TError, TNeeds>(
  sessionId: string,
  history: boolean,
  stream: Effect.Effect<TStream, TError, TNeeds>,
) =>
  Effect.all(
    [stream, history ? readApprovalHistory(sessionId) : Effect.succeed([])],
    { concurrency: 2 },
  );

/**
 * The transcript of one Session and whether a turn runs on it now; `history`
 * as `hasHistory` reads the Session. The page's `histories` hold what it read,
 * so the next read asks for the newer messages alone. A busy Node fails the read,
 * so the page keeps the transcript it shows.
 */
export const readTranscript = (
  sessionId: string,
  history: boolean,
  histories?: HeldHistories,
) =>
  withApprovals(
    sessionId,
    history,
    readStream(sessionId, history, histories),
  ).pipe(
    Effect.map(
      ([
        { activeTurn, earlier, fault, messages, queue },
        approvals,
      ]): ReadTranscript => ({
        ...(activeTurn === undefined ? {} : { activeTurnId: activeTurn.id }),
        ...(approvals.length === 0 ? {} : { approvals }),
        ...(earlier === undefined || earlier === 0 ? {} : { earlier }),
        ...(fault === undefined ? {} : { fault }),
        messages,
        queue: (queue ?? []).map(({ id, inputPreview, revision }) => ({
          id,
          revision,
          text: inputPreview,
        })),
        running: activeTurn !== undefined,
        sessionId,
      }),
    ),
  );

/**
 * The transcript the page shows (`readTranscript`): a whole read becomes the
 * one a busy read shows again, marked busy (`heldThroughBusy`), so the view
 * keeps the last data and says "Refreshing…".
 */
export const readShownTranscript = (
  sessionId: string,
  history: boolean,
  { histories, shown }: Pick<ReadCache, "histories" | "shown">,
) =>
  readTranscript(sessionId, history, histories).pipe(
    Effect.tap((read) =>
      read.fault === undefined
        ? Ref.set(shown, Option.some(read))
        : Effect.void,
    ),
    Effect.catch(() =>
      Effect.map(Ref.get(shown), (held) =>
        heldThroughBusy(Option.getOrUndefined(held), sessionId),
      ),
    ),
  );
