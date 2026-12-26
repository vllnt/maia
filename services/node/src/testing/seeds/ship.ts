import { Effect, Option, Semaphore } from "effect";

import {
  type GhRestRequest,
  GhWriteFailure,
  type GhWriteReason,
} from "../../github/host/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { makePreviewProofs } from "../../session/preview-proof/index.js";
import type {
  SessionShipGit,
  ShipSnapshot,
} from "../../session/worktree/index.js";
import {
  makeShipDatabaseOperations,
  type ShipServices,
} from "../../ship/index.js";
import { makeSessionTestDatabase } from "../database/index.js";

export const OPERATOR = "actor_local_user";
export const REPOSITORY = "acme/app";
export const BRANCH = "maia/workspace_01";
export const SESSION_ID = "session_01";

/** A revision of one repeated hex digit, so each test names its commits plainly. */
export const revisionOf = (digit: string): string => digit.repeat(40);

export const HEAD = revisionOf("a");
export const HEAD_TREE = revisionOf("b");
export const WORK_TREE = revisionOf("c");
export const COMMITTED = revisionOf("d");
export const MERGED = revisionOf("e");

export type FakePull = {
  readonly base: string;
  readonly body: string;
  readonly draft: boolean;
  readonly head: string;
  readonly headRevision: string;
  readonly mergeRevision?: string;
  readonly number: number;
  readonly state: "closed" | "open";
  readonly title: string;
};

/**
 * What the fake code host holds: one repository, its pull requests, every
 * call, refusals a test queues and calls it holds. A `lost` refusal answers
 * after the call took effect, as a connection that drops does.
 */
export type FakeCodeHostState = {
  allowed: { merge: boolean; rebase: boolean; squash: boolean };
  readonly calls: GhRestRequest[];
  readonly defaultBranch: string;
  readonly holds: {
    readonly match: RegExp;
    readonly until: Effect.Effect<void>;
  }[];
  nextNumber: number;
  readonly pulls: Map<number, FakePull>;
  readonly refusals: {
    readonly lost?: true;
    readonly match: RegExp;
    readonly reason: GhWriteReason;
  }[];
};

type Route = (
  state: FakeCodeHostState,
  request: GhRestRequest,
) => Effect.Effect<string, GhWriteFailure>;

const pullBody = (pull: FakePull) =>
  JSON.stringify({
    base: { ref: pull.base },
    body: pull.body.length === 0 ? Option.getOrNull(Option.none()) : pull.body,
    draft: pull.draft,
    head: { ref: pull.head, sha: pull.headRevision },
    ["html_url"]: `https://github.com/${REPOSITORY}/pull/${String(pull.number)}`,
    ["merge_commit_sha"]: pull.mergeRevision,
    ["mergeable_state"]: pull.state === "open" ? "clean" : "unknown",
    merged: pull.mergeRevision !== undefined,
    number: pull.number,
    state: pull.state,
    title: pull.title,
  });

const text = (request: GhRestRequest, name: string): string => {
  const value = request.fields?.[name];
  return typeof value === "string" ? value : "";
};

const notFound = () => new GhWriteFailure({ reason: "not_found" });

const save = (state: FakeCodeHostState, pull: FakePull) => {
  state.pulls.set(pull.number, pull);
  return Effect.succeed(pullBody(pull));
};

const pullAt = (state: FakeCodeHostState, path: string) =>
  Option.fromNullishOr(
    state.pulls.get(Number(/pulls\/(\d+)/u.exec(path)?.[1])),
  );

const readRepository: Route = (state) =>
  Effect.succeed(
    JSON.stringify({
      ["allow_merge_commit"]: state.allowed.merge,
      ["allow_rebase_merge"]: state.allowed.rebase,
      ["allow_squash_merge"]: state.allowed.squash,
      ["default_branch"]: state.defaultBranch,
    }),
  );

const listOpen: Route = (state, { path }) => {
  const head = decodeURIComponent(/head=([^&]+)/u.exec(path)?.[1] ?? "").split(
    ":",
  )[1];
  const open = [...state.pulls.values()].filter(
    (pull) => pull.state === "open" && pull.head === head,
  );
  return Effect.succeed(`[${open.map(pullBody).join(",")}]`);
};

const createPull: Route = (state, request) =>
  save(state, {
    base: text(request, "base"),
    body: text(request, "body"),
    draft: request.fields?.draft === true,
    head: text(request, "head"),
    headRevision: COMMITTED,
    number: state.nextNumber++,
    state: "open",
    title: text(request, "title"),
  });

const updatePull: Route = (state, request) =>
  Option.match(pullAt(state, request.path), {
    onNone: () => Effect.fail(notFound()),
    onSome: (pull) =>
      save(state, {
        ...pull,
        body: text(request, "body"),
        title: text(request, "title"),
      }),
  });

const readPull: Route = (state, { path }) =>
  Option.match(pullAt(state, path), {
    onNone: () => Effect.fail(notFound()),
    onSome: (pull) => Effect.succeed(pullBody(pull)),
  });

/** Merges at the head the call names, as the code host does: a moved head is a conflict. */
const mergePull: Route = (state, request) => {
  const pull = Option.getOrUndefined(pullAt(state, request.path));
  if (pull?.state !== "open")
    return Effect.fail(new GhWriteFailure({ reason: "rejected" }));
  if (text(request, "sha") !== pull.headRevision)
    return Effect.fail(new GhWriteFailure({ reason: "conflict" }));
  state.pulls.set(pull.number, {
    ...pull,
    mergeRevision: MERGED,
    state: "closed",
  });
  return Effect.succeed(JSON.stringify({ merged: true, sha: MERGED }));
};

const ROUTES: readonly (readonly [RegExp, Route])[] = [
  [
    /^GET user$/u,
    () =>
      Effect.succeed(JSON.stringify({ id: 1, login: "octo", name: "Octo" })),
  ],
  [/^GET repos\/acme\/app$/u, readRepository],
  [/^GET repos\/acme\/app\/pulls\?head=/u, listOpen],
  [/^POST repos\/acme\/app\/pulls$/u, createPull],
  [/^PATCH repos\/acme\/app\/pulls\/\d+$/u, updatePull],
  [/^GET repos\/acme\/app\/pulls\/\d+$/u, readPull],
  [/^PUT repos\/acme\/app\/pulls\/\d+\/merge$/u, mergePull],
];

const route = (state: FakeCodeHostState, request: GhRestRequest) => {
  const key = `${request.method} ${request.path}`;
  const found = ROUTES.find(([match]) => match.test(key));
  return found === undefined
    ? Effect.fail(notFound())
    : found[1](state, request);
};

/** Takes the first queued entry that matches the call, if any. */
const takeMatch = <TEntry extends { readonly match: RegExp }>(
  entries: TEntry[],
  key: string,
): TEntry | undefined => {
  const entry = entries.find(({ match }) => match.test(key));
  if (entry !== undefined) entries.splice(entries.indexOf(entry), 1);
  return entry;
};

/** The route's answer, or the refusal: before the call takes effect, or after it, losing the answer. */
const refusedOr = (
  state: FakeCodeHostState,
  request: GhRestRequest,
  refusal: FakeCodeHostState["refusals"][number] | undefined,
) => {
  if (refusal === undefined) return route(state, request);
  const failure = Effect.fail(new GhWriteFailure({ reason: refusal.reason }));
  return refusal.lost === true
    ? route(state, request).pipe(Effect.andThen(failure))
    : failure;
};

/** One call: held while a matching hold waits, then the first queued refusal that matches it, else its route. */
const answer = (state: FakeCodeHostState, request: GhRestRequest) =>
  Effect.suspend(() => {
    state.calls.push(request);
    const key = `${request.method} ${request.path}`;
    const hold = takeMatch(state.holds, key);
    const answered = Effect.suspend(() =>
      refusedOr(state, request, takeMatch(state.refusals, key)),
    );
    return hold === undefined
      ? answered
      : hold.until.pipe(Effect.andThen(answered));
  });

/**
 * A code host that answers the REST calls a ship and a merge make: one
 * repository, its pull requests and the signed-in account.
 */
export const makeFakeCodeHost = () => {
  const state: FakeCodeHostState = {
    allowed: { merge: false, rebase: false, squash: true },
    calls: [],
    defaultBranch: "main",
    holds: [],
    nextNumber: 7,
    pulls: new Map(),
    refusals: [],
  };
  return { rest: (request: GhRestRequest) => answer(state, request), state };
};

export type FakeCodeHost = ReturnType<typeof makeFakeCodeHost>;

type FakeWorktreeState = {
  readonly commits: Parameters<SessionShipGit["commit"]>[0][];
  readonly pushes: Parameters<SessionShipGit["push"]>[0][];
  snapshot: ShipSnapshot;
};

/** A commit moves the head with a compare-and-set, as Git does, then runs `landed`. */
const commitIn =
  (state: FakeWorktreeState): SessionShipGit["commit"] =>
  (commit) =>
    Effect.suspend(() => {
      if (commit.headRevision !== state.snapshot.headRevision)
        return Effect.fail(
          makeNodeRuntimeError("storage_conflict", "The branch moved."),
        );
      state.commits.push(commit);
      state.snapshot = {
        ...state.snapshot,
        ahead: state.snapshot.ahead + 1,
        files: [],
        headRevision: COMMITTED,
        headTree: commit.tree,
        parentRevision: commit.headRevision,
        tree: commit.tree,
      };
      return commit.landed.pipe(Effect.as(COMMITTED));
    });

const WORKTREE: ShipSnapshot = {
  ahead: 0,
  behind: 0,
  branch: BRANCH,
  files: [
    { deletions: 1, insertions: 3, path: "src/app.ts", status: "modified" },
  ],
  headRevision: HEAD,
  headTree: HEAD_TREE,
  remote: "origin",
  repository: REPOSITORY,
  sessionId: SESSION_ID,
  tree: WORK_TREE,
};

/**
 * A Session worktree whose snapshot a test sets: one modified file on
 * `HEAD`, nothing pushed yet. A push records the code host's new tip.
 */
export const makeFakeWorktree = (initial: Partial<ShipSnapshot> = {}) => {
  const state: FakeWorktreeState = {
    commits: [],
    pushes: [],
    snapshot: { ...WORKTREE, ...initial },
  };
  const ship: SessionShipGit = {
    commit: commitIn(state),
    push: (push) =>
      Effect.sync(() => {
        state.pushes.push(push);
        state.snapshot = {
          ...state.snapshot,
          ahead: 0,
          remoteRevision: push.revision,
        };
      }).pipe(Effect.andThen(push.landed)),
    read: () => Effect.sync(() => state.snapshot),
  };
  return { ship, state };
};

/** The push credential a signed-in `gh` hands out. */
const PUSH_ACCESS = {
  credentialHelper: "!gh auth git-credential",
  deadlineMilliseconds: 120_000,
  environment: { ["PATH"]: "/usr/bin" },
  origin: "https://github.com",
};

/**
 * Ship services over a fake worktree and code host and the Node's real
 * journal in a migrated test database. The Session's title is the default
 * commit subject; `links` records each link the ship asks for.
 */
export const makeShipFixture = Effect.fn("ShipFixture.make")(function* (
  options: { readonly worktree?: Partial<ShipSnapshot> } = {},
) {
  const database = makeSessionTestDatabase();
  const { ship: store } = makeShipDatabaseOperations({
    database,
    previewProofs: makePreviewProofs(),
    semaphore: yield* Semaphore.make(1),
  });
  const codeHost = makeFakeCodeHost();
  const worktree = makeFakeWorktree(options.worktree);
  const links: string[] = [];
  const services: ShipServices = {
    host: { pushAccess: Effect.succeed(PUSH_ACCESS), rest: codeHost.rest },
    link: ({ commandId }) =>
      Effect.sync(() => {
        links.push(commandId);
        return Option.some("prlink_1");
      }),
    store: {
      ...store,
      sessionTitle: () => Effect.succeed("Fix the login page"),
    },
    worktrees: worktree.ship,
  };
  return { codeHost, database, links, services, worktree };
});

export type ShipFixture = Effect.Success<ReturnType<typeof makeShipFixture>>;
