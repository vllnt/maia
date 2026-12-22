import type { Connection } from "@maiaos/protocol";
import { Effect, type FileSystem, Option, Schema } from "effect";

import {
  type CodexRouteBudget,
  type CodexSessionChannel,
  openCodexReadChannel,
} from "../../harness/codex/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";

import {
  cutWindow,
  filled,
  follows,
  type ListingWindow,
  type Position,
} from "./window.js";

/** One Codex thread as discovery keeps it; `preview` and `name` are content. */
export type CodexThread = {
  readonly active: boolean;
  readonly branch?: string;
  readonly createdAt: number;
  readonly cwd: string;
  readonly id: string;
  readonly model?: string;
  readonly name?: string;
  readonly preview: string;
  readonly updatedAt: number;
};

export type CodexThreadListing = {
  readonly maiaOwned: number;
  /** Set when the window held more threads than one listing keeps; see `Cut`. */
  readonly resumeAfter?: Position;
  readonly subagent: number;
  readonly threads: readonly CodexThread[];
};

/** One raw thread item and the ID of the Codex turn it belongs to, when Codex names one. */
export type CodexThreadItem = {
  readonly item: unknown;
  readonly turnId?: string;
};

/** The account folder a read opens: the user's own, or a Maia-managed account's. */
export type CodexConfigRoot = Connection["configRoot"];

/** Discovery lists and shows the user's own threads. */
const USER_ACCOUNT: CodexConfigRoot = { kind: "system-default" };

export type CodexThreadStore = {
  /**
   * Raw thread items in order, each with its turn, for one bounded history
   * page, read from that account's folder alone.
   */
  readonly items: (
    threadId: string,
    configRoot: CodexConfigRoot,
  ) => Effect.Effect<readonly CodexThreadItem[], NodeRuntimeError>;
  /**
   * User threads updated at or after `since` and, when resuming a page, at or
   * before `before` (epoch milliseconds); the listing drops newer threads.
   */
  readonly list: (
    window: ListingWindow,
  ) => Effect.Effect<CodexThreadListing, NodeRuntimeError>;
  readonly show: (
    threadId: string,
  ) => Effect.Effect<CodexThread | undefined, NodeRuntimeError>;
};

export type CodexDiscoveryDependencies = {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly maiaVersion: string;
  readonly manager: ProcessResourceManagerService;
  readonly resolveExecutable: () => Effect.Effect<
    {
      readonly executable: string;
      readonly prefixArguments: readonly string[];
    },
    NodeRuntimeError
  >;
  /** A Node-private directory for the app-server that discovery runs. */
  readonly temporaryDirectory: string;
};

const PAGE_SIZE = 50;
/** Threads one listing keeps. */
const MAXIMUM_KEPT = 3000;
/** Pages one listing reads, kept or skipped: a resume deeper than this ends truncated. */
const MAXIMUM_PAGES = 200;
const HISTORY_BUDGET: CodexRouteBudget = {
  maximumBytes: 16 * 1024 * 1024,
  maximumChunks: 65_536,
  maximumRecords: 65_536,
};
const LISTED_SOURCE_KINDS = [
  "appServer",
  "cli",
  "exec",
  "subAgent",
  "subAgentCompact",
  "subAgentOther",
  "subAgentReview",
  "subAgentThreadSpawn",
  "unknown",
  "vscode",
] as const;
/** `threadSource` values of threads a person started; anything else is a worker. */
const USER_THREAD_SOURCES = new Set(["realtime_voice", "user", "voice_chat"]);
/** Maia's own Codex workers identify as this client. */
const MAIA_ORIGINATOR = "maia_node";

const nullable = <TSchema extends Schema.Top>(schema: TSchema) =>
  Schema.optional(Schema.NullOr(schema));

const threadSchema = Schema.Struct({
  createdAt: Schema.Number,
  cwd: Schema.String,
  ephemeral: Schema.Boolean,
  gitInfo: nullable(Schema.Struct({ branch: nullable(Schema.String) })),
  id: Schema.String,
  model: nullable(Schema.String),
  name: nullable(Schema.String),
  originator: nullable(Schema.String),
  parentThreadId: nullable(Schema.String),
  preview: Schema.String,
  source: Schema.Unknown,
  status: Schema.Struct({ type: Schema.String }),
  threadSource: nullable(Schema.String),
  updatedAt: Schema.Number,
});
type RawThread = typeof threadSchema.Type;

const decodeOptions = { onExcessProperty: "ignore" } as const;
const decodeList = Schema.decodeUnknownEffect(
  Schema.Struct({
    data: Schema.Array(threadSchema),
    nextCursor: nullable(Schema.String),
  }),
  decodeOptions,
);
const decodeRead = Schema.decodeUnknownEffect(
  Schema.Struct({ thread: threadSchema }),
  decodeOptions,
);
/** A Codex turn: its ID, which a legacy thread may lack, and its items. */
const turnSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  items: Schema.Array(Schema.Unknown),
});

/** Each turn's items in order, each with the turn's ID. */
const turnItems = (
  turns: readonly (typeof turnSchema.Type)[],
): readonly CodexThreadItem[] =>
  turns.flatMap(({ id, items }) =>
    items.map((item) => (id === undefined ? { item } : { item, turnId: id })),
  );

const decodeTurns = Schema.decodeUnknownEffect(
  Schema.Struct({
    thread: Schema.Struct({
      turns: Schema.Array(turnSchema),
    }),
  }),
  decodeOptions,
);

const decodeMode = Schema.decodeUnknownEffect(
  Schema.Struct({
    thread: Schema.Struct({
      historyMode: nullable(Schema.Literals(["legacy", "paginated"])),
    }),
  }),
  decodeOptions,
);
const decodeTurnPage = Schema.decodeUnknownEffect(
  Schema.Struct({
    data: Schema.Array(turnSchema),
    nextCursor: nullable(Schema.String),
  }),
  decodeOptions,
);

const invalidAnswer = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "Codex returned a thread shape this Maia does not read.",
  );

const isSubagent = (thread: RawThread): boolean =>
  thread.ephemeral ||
  (thread.parentThreadId ?? undefined) !== undefined ||
  (typeof thread.source === "object" &&
    thread.source !== null &&
    "subAgent" in thread.source) ||
  (thread.threadSource !== undefined &&
    thread.threadSource !== null &&
    !USER_THREAD_SOURCES.has(thread.threadSource));

const toThread = (thread: RawThread): CodexThread => {
  const branch = thread.gitInfo?.branch ?? undefined;
  const model = thread.model ?? undefined;
  const name = thread.name ?? undefined;
  return {
    active: thread.status.type === "active",
    ...(branch === undefined ? {} : { branch }),
    createdAt: thread.createdAt * 1000,
    cwd: thread.cwd,
    id: thread.id,
    ...(model === undefined ? {} : { model }),
    ...(name === undefined ? {} : { name }),
    preview: thread.preview,
    updatedAt: thread.updatedAt * 1000,
  };
};

const prepareDirectory = (dependencies: CodexDiscoveryDependencies) =>
  dependencies.fileSystem
    .makeDirectory(dependencies.temporaryDirectory, {
      mode: 0o700,
      recursive: true,
    })
    .pipe(
      Effect.mapError(() =>
        makeNodeRuntimeError(
          "storage_failed",
          "The discovery directory could not be prepared.",
        ),
      ),
    );

/**
 * How long one read may take, from the launch of its app-server to its last
 * answer. A channel request has no deadline of its own, so a harness that
 * never answers a method would otherwise hold its request slot until the Node
 * stops. A client gives these operations 15 s (`HASHING_DEADLINE_MS` in
 * `packages/sdk/src/node/deadlines.ts`), and a request may first wait 3 s for
 * a slot (`ORDINARY_TURNS` in `runtime/node-api/request/answer-status/executor.ts`): 10 s
 * leaves 2 s for the rest of the handler, so the Node answers before the
 * client gives up. The Node cannot import the SDK's constant: keep this
 * below it.
 */
const READ_DEADLINE = "10 seconds";

const unanswered = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "deadline_exceeded",
      "The harness did not answer the session read in time; try again.",
      true,
    ),
  );

/**
 * One read on its own app-server. The deadline interrupts the read and closes
 * its scope, which ends the process and returns its probe permit, before the
 * caller sees the retryable refusal.
 */
const withChannel = <TValue>(
  dependencies: CodexDiscoveryDependencies,
  use: (
    channel: CodexSessionChannel,
  ) => Effect.Effect<TValue, NodeRuntimeError>,
  configRoot: CodexConfigRoot,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* prepareDirectory(dependencies);
      const channel = yield* openCodexReadChannel({
        commandId: "discovery.codex",
        configRoot,
        environment: dependencies.environment,
        executable: yield* dependencies.resolveExecutable(),
        maiaVersion: dependencies.maiaVersion,
        manager: dependencies.manager,
        temporaryDirectory: dependencies.temporaryDirectory,
      });
      return yield* use(channel);
    }),
  ).pipe(Effect.timeoutOrElse({ duration: READ_DEADLINE, orElse: unanswered }));

const schemaFailure = (
  error: NodeRuntimeError | Schema.SchemaError,
): NodeRuntimeError =>
  error instanceof NodeRuntimeError ? error : invalidAnswer();

/**
 * Every source kind, scripted `exec` runs included, so worker threads arrive
 * and discovery counts them; an empty `modelProviders` lists every
 * provider's threads, where omitting it lists the configured provider's
 * alone. `useStateDbOnly` keeps Codex from repairing its state database
 * during a read.
 */
const listPage = (channel: CodexSessionChannel, cursor: string | undefined) =>
  channel
    .request({
      method: "thread/list",
      params: {
        ...(cursor === undefined ? {} : { cursor }),
        limit: PAGE_SIZE,
        modelProviders: [],
        sortDirection: "desc",
        sortKey: "updated_at",
        sourceKinds: LISTED_SOURCE_KINDS,
        useStateDbOnly: true,
      },
    })
    .pipe(Effect.flatMap(decodeList), Effect.mapError(schemaFailure));

type Accumulated = {
  /** More threads in the window follow the pages read. */
  readonly more: boolean;
  readonly page: number;
  /** Every thread read, Maia's own and workers included. */
  readonly raw: readonly RawThread[];
};

const accumulate = (
  accumulated: Accumulated,
  recent: readonly RawThread[],
): Accumulated => ({
  more: accumulated.more,
  page: accumulated.page + 1,
  raw: [...accumulated.raw, ...recent],
});

/** Newest first, until a thread falls outside the window or pages run out. */
const listPages = (
  channel: CodexSessionChannel,
  window: ListingWindow,
  state: Accumulated & { readonly cursor?: string },
): Effect.Effect<Accumulated, NodeRuntimeError> =>
  listPage(channel, state.cursor).pipe(
    Effect.flatMap((answer) => {
      const recent = answer.data.filter(
        (thread) => thread.updatedAt * 1000 >= window.since,
      );
      const wanted = recent.filter((thread) =>
        follows(window.after, thread.updatedAt * 1000, window.keyOf(thread.id)),
      );
      const next = accumulate(state, wanted);
      const cursor = answer.nextCursor ?? undefined;
      const inWindow =
        cursor !== undefined && recent.length === answer.data.length;
      if (!inWindow) return Effect.succeed(next);
      const tailTime = (answer.data.at(-1)?.updatedAt ?? 0) * 1000;
      const times = next.raw.map((thread) => thread.updatedAt * 1000);
      return next.page >= MAXIMUM_PAGES || filled(times, MAXIMUM_KEPT, tailTime)
        ? Effect.succeed({ ...next, more: true })
        : listPages(channel, window, { ...next, cursor });
    }),
  );

const readThread = (
  channel: CodexSessionChannel,
  threadId: string,
  includeTurns: boolean,
) =>
  channel.request({
    ...(includeTurns ? { budget: HISTORY_BUDGET } : {}),
    method: "thread/read",
    params: { includeTurns, threadId },
  });

const listingOf = (
  window: ListingWindow,
  accumulated: Accumulated,
): CodexThreadListing => {
  const cut = cutWindow(accumulated.raw, {
    limit: MAXIMUM_KEPT,
    more: accumulated.more,
    positionOf: (thread) => ({
      key: window.keyOf(thread.id),
      time: thread.updatedAt * 1000,
    }),
  });
  const owned = cut.kept.filter(
    (thread) => thread.originator === MAIA_ORIGINATOR,
  );
  const users = cut.kept.filter(
    (thread) => thread.originator !== MAIA_ORIGINATOR,
  );
  return {
    maiaOwned: owned.length,
    ...(cut.resumeAfter === undefined ? {} : { resumeAfter: cut.resumeAfter }),
    subagent: users.filter(isSubagent).length,
    threads: users.filter((thread) => !isSubagent(thread)).map(toThread),
  };
};

const userThread = (thread: RawThread): CodexThread | undefined =>
  isSubagent(thread) || thread.originator === MAIA_ORIGINATOR
    ? undefined
    : toThread(thread);

/** A thread Codex does not know reads as absent; a malformed one fails. */
const showThread = (channel: CodexSessionChannel, threadId: string) =>
  readThread(channel, threadId, false).pipe(
    Effect.map(Option.some),
    Effect.orElseSucceed(() => Option.none<unknown>()),
    Effect.flatMap((answer) =>
      Option.isNone(answer)
        ? Effect.undefined
        : decodeRead(answer.value).pipe(
            Effect.map(({ thread }) => userThread(thread)),
            Effect.mapError(invalidAnswer),
          ),
    ),
  );

const turnPage = (
  channel: CodexSessionChannel,
  threadId: string,
  cursor: string | undefined,
) =>
  channel
    .request({
      budget: HISTORY_BUDGET,
      method: "thread/turns/list",
      params: {
        ...(cursor === undefined ? {} : { cursor }),
        itemsView: "full",
        limit: 100,
        sortDirection: "asc",
        threadId,
      },
    })
    .pipe(Effect.flatMap(decodeTurnPage), Effect.mapError(schemaFailure));

/** Reads until the harness ends the history or the shared channel deadline expires. */
const turnPages = (channel: CodexSessionChannel, threadId: string) =>
  Effect.suspend(() => {
    const seen = new Set<string>();
    const items: CodexThreadItem[] = [];
    let cursor: string | undefined;
    let more = true;
    return Effect.whileLoop({
      body: () => {
        if (cursor !== undefined) {
          if (seen.has(cursor)) return Effect.fail(invalidAnswer());
          seen.add(cursor);
        }
        return turnPage(channel, threadId, cursor);
      },
      step: (answer) => {
        items.push(...turnItems(answer.data));
        cursor = answer.nextCursor ?? undefined;
        more = cursor !== undefined;
      },
      while: () => more,
    }).pipe(Effect.as(items));
  });

/**
 * Paginated threads page through `thread/turns/list`; a legacy thread has no
 * pages, so `thread/read` hydrates its turns, which Codex supports for it.
 */
const threadItems = (channel: CodexSessionChannel, threadId: string) =>
  readThread(channel, threadId, false).pipe(
    Effect.flatMap(decodeMode),
    Effect.mapError(schemaFailure),
    Effect.flatMap(({ thread }) =>
      thread.historyMode === "paginated"
        ? turnPages(channel, threadId)
        : readThread(channel, threadId, true).pipe(
            Effect.flatMap(decodeTurns),
            Effect.map((answer) => turnItems(answer.thread.turns)),
            Effect.mapError(schemaFailure),
          ),
    ),
  );

/**
 * Codex threads through `codex app-server`: listings on the system-default
 * account root, a history page on the account root its Session runs on.
 */
export const makeCodexThreadStore = (
  dependencies: CodexDiscoveryDependencies,
): CodexThreadStore => ({
  items: (threadId, configRoot) =>
    withChannel(
      dependencies,
      (channel) => threadItems(channel, threadId),
      configRoot,
    ),
  list: (window) =>
    withChannel(
      dependencies,
      (channel) =>
        listPages(channel, window, { more: false, page: 0, raw: [] }),
      USER_ACCOUNT,
    ).pipe(Effect.map((accumulated) => listingOf(window, accumulated))),
  show: (threadId) =>
    withChannel(
      dependencies,
      (channel) => showThread(channel, threadId),
      USER_ACCOUNT,
    ),
});
