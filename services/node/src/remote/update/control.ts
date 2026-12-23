import { dirname, join } from "node:path";

import { Clock, DateTime, Effect, FileSystem } from "effect";

import {
  DOORBELL_FILE,
  machinePauseFile,
  pauseUpdates,
  RemoteInstallError,
  resumeUpdates,
  UPDATER_FILES,
  updaterDirectoryOf,
} from "../install/index.js";

import { movesBackOrUnclear, staleBecause } from "./run/index.js";
import { lockPathOf, withUpdateLock } from "./state/index.js";
import {
  policyPathOf,
  type PolicyReading,
  readPolicy,
  type UpdatePolicy,
  writePolicy,
} from "./state/index.js";
import {
  identityOfKey,
  type NodeIdentity,
  type NodeState,
  readState,
  type UpdaterState,
  withNode,
  writePrivateFile,
  writeState,
} from "./state/index.js";

const REASON_LIMIT = 256;
const REPAIR_LIMIT = 2048;
/** The most Nodes an overview lists, as the protocol bounds it. */
const NODE_LIMIT = 64;

/**
 * The files of one profile's updater on this machine: its pause flag and its
 * state, and the machine-wide pause that also stops it.
 */
export type UpdaterFiles = {
  readonly machinePause?: string;
  readonly pause: string;
  readonly state: string;
};

/** The updater files of `profile`, in its own folder (see `updaterDirectoryOf`). */
export const updaterFilesOf = (
  profile: string,
): Effect.Effect<UpdaterFiles, RemoteInstallError> =>
  Effect.zipWith(
    updaterDirectoryOf(profile),
    machinePauseFile,
    (folder, machinePause) => ({
      machinePause,
      pause: join(folder, UPDATER_FILES.pause),
      state: join(folder, UPDATER_FILES.state),
    }),
  );

/** What the updater remembers about one Node it maintains. */
export type UpdaterNodeView = {
  readonly failed?: string;
  /** Why the updater holds `failed` when it never started to install it. */
  readonly heldReason?: string;
  readonly installing?: string;
  readonly name: string;
  readonly reachedAt?: string;
  readonly repair?: string;
  readonly rollbackRequested?: true;
  readonly version?: string;
  readonly watching?: string;
};

export type UpdaterOverview = {
  readonly nodes: readonly UpdaterNodeView[];
  readonly paused: boolean;
  readonly reason?: string;
};

/** A person's request to install a release now: the release and when the person asked (ISO time). */
export type UpdaterRequest = {
  readonly at: string;
  readonly version: string;
};

/** The release a run deferred because the Node was busy, and when the first such run did (ISO time). */
export type UpdaterWaiting = {
  readonly since: string;
  readonly version: string;
};

/** One record of the updater with the identity its state key carries (a key `stateKey` did not write has none), and the request to install a release now and the busy deferral, which the views leave out. */
export type UpdaterNodeEntry = {
  readonly identity?: NodeIdentity;
  readonly requested?: UpdaterRequest;
  readonly view: UpdaterNodeView;
  readonly waiting?: UpdaterWaiting;
};

/** The release the updater's last run found on its channel, and when (ISO time). */
export type UpdaterAvailable = {
  readonly channel: string;
  readonly checkedAt: string;
  readonly version: string;
};

/** What the updater remembers about the web app of this machine, as its state file holds it, with ISO times. */
export type UpdaterWeb = {
  readonly failure?: {
    readonly at: string;
    readonly attempts: number;
    readonly text: string;
    readonly version: string;
  };
  readonly live?: { readonly at: string; readonly version: string };
};

/** Every record of the updater, which an overview cuts to its bound. */
export type UpdaterListing = {
  readonly available?: UpdaterAvailable;
  readonly nodes: readonly UpdaterNodeEntry[];
  readonly paused: boolean;
  readonly reason?: string;
  readonly web?: UpdaterWeb;
};

/** A flag the machine cannot read also pauses, as the install path reads it. */
const readPause = (file: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const paused = yield* fileSystem
      .exists(file)
      .pipe(Effect.orElseSucceed(() => true));
    if (!paused) return { paused };
    const reason = yield* fileSystem
      .readFileString(file)
      .pipe(Effect.orElseSucceed(() => ""));
    const text = reason.trim().slice(0, REASON_LIMIT);
    return text === "" ? { paused } : { paused, reason: text };
  });

/** The profile's pause, else the machine-wide one: either stops the profile's updates. */
const readPaused = ({ machinePause, pause }: UpdaterFiles) =>
  Effect.gen(function* () {
    const own = yield* readPause(pause);
    if (own.paused || machinePause === undefined) return own;
    return yield* readPause(machinePause);
  });

const nameOf = (key: string): string => key.split("|", 1)[0] ?? key;

const viewOf = (state: UpdaterState, key: string): UpdaterNodeView => {
  const node = state.nodes[key];
  const installing = state.attempts?.[key];
  return {
    ...(node?.failed === undefined ? {} : { failed: node.failed }),
    ...(node?.held === undefined || node.held.version !== node.failed
      ? {}
      : { heldReason: node.held.reason.slice(0, REPAIR_LIMIT) }),
    ...(installing === undefined ? {} : { installing }),
    name: nameOf(key),
    ...(node?.reachedAt === undefined
      ? {}
      : {
          reachedAt: DateTime.formatIso(DateTime.makeUnsafe(node.reachedAt)),
        }),
    ...(node?.repair === undefined
      ? {}
      : { repair: node.repair.text.slice(0, REPAIR_LIMIT) }),
    ...(node?.rollback === undefined ? {} : { rollbackRequested: true }),
    ...(node?.version === undefined ? {} : { version: node.version }),
    ...(node?.watch === undefined ? {} : { watching: node.watch }),
  };
};

const isoOf = (millis: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(millis));

const availableOf = (
  available: NonNullable<UpdaterState["available"]>,
): UpdaterAvailable => ({
  ...available,
  checkedAt: isoOf(available.checkedAt),
});

const webOf = ({
  failure,
  live,
}: NonNullable<UpdaterState["web"]>): UpdaterWeb => ({
  ...(failure === undefined
    ? {}
    : {
        failure: {
          ...failure,
          at: isoOf(failure.at),
          text: failure.text.slice(0, REASON_LIMIT),
        },
      }),
  ...(live === undefined ? {} : { live: { ...live, at: isoOf(live.at) } }),
});

const entryOf = (state: UpdaterState, key: string): UpdaterNodeEntry => {
  const identity = identityOfKey(key);
  const request = state.nodes[key]?.requested;
  const busy = state.nodes[key]?.busy;
  return {
    ...(identity === undefined ? {} : { identity }),
    ...(request === undefined
      ? {}
      : {
          requested: {
            at: DateTime.formatIso(DateTime.makeUnsafe(request.at)),
            version: request.version,
          },
        }),
    view: viewOf(state, key),
    ...(busy === undefined
      ? {}
      : { waiting: { since: isoOf(busy.since), version: busy.version } }),
  };
};

/** The pause flag and every Node the updater has a record of, by key. */
export const readListing = (
  files: UpdaterFiles,
): Effect.Effect<UpdaterListing, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const [pause, state] = yield* Effect.all([
      readPaused(files),
      readState(files.state),
    ]);
    const keys = [
      ...new Set([
        ...Object.keys(state.nodes),
        ...Object.keys(state.attempts ?? {}),
      ]),
    ].toSorted();
    const { available, web } = state;
    return {
      ...pause,
      ...(available === undefined ? {} : { available: availableOf(available) }),
      nodes: keys.map((key) => entryOf(state, key)),
      ...(web === undefined ? {} : { web: webOf(web) }),
    };
  });

/** The pause flag and, for each Node the updater has a record of (the first 64 by name), what it remembers. */
export const readOverview = (
  files: UpdaterFiles,
): Effect.Effect<UpdaterOverview, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.map(
    readListing(files),
    ({ available: _found, nodes, web: _web, ...rest }) => ({
      ...rest,
      nodes: nodes.slice(0, NODE_LIMIT).map(({ view }) => view),
    }),
  );

/** The update policy the updater applies on this machine. */
export const readPolicyWith = (
  files: UpdaterFiles,
): Effect.Effect<PolicyReading, never, FileSystem.FileSystem> =>
  readPolicy(policyPathOf(files.state));

/** Writes the update policy the updater reads at its next run. */
export const setPolicyWith = (
  files: UpdaterFiles,
  policy: UpdatePolicy,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  writePolicy(policyPathOf(files.state), policy);

/**
 * What `node.update.check` reports from the updater's files: what the last
 * run found, the channel it follows (canary until a run has recorded one), the
 * policy it applies, the pause and this machine's own Node in the updater's
 * records (`node`), which is the one `local` record that carries `profile`, and
 * none when no record or more than one fits. `requested` is that Node's request
 * to install a release now, left out once the next run would drop it: a day
 * has passed, or the updater has recorded another release. `web` is what the
 * updater remembers about the web app of this machine, left out when it
 * remembers nothing.
 */
export type UpdaterCheck = {
  readonly available?: UpdaterAvailable;
  readonly channel: string;
  readonly node?: string;
  readonly paused: boolean;
  readonly policy: PolicyReading;
  readonly reason?: string;
  readonly requested?: UpdaterRequest;
  readonly web?: UpdaterWeb;
};

/** True while the next run would still act on the request: it names the release the updater recorded and is under a day old. */
const stillHolds = (
  request: UpdaterRequest,
  release: string | undefined,
  now: number,
): boolean =>
  release !== undefined &&
  staleBecause(
    {
      at: DateTime.toEpochMillis(DateTime.makeUnsafe(request.at)),
      version: request.version,
    },
    release,
    now,
  ) === undefined;

/** This machine's own Node in the updater's records: the one `local` record that carries `profile`, and none when no record or more than one fits. */
const ownEntry = (
  nodes: readonly UpdaterNodeEntry[],
  profile: string,
): undefined | UpdaterNodeEntry => {
  const own = nodes.filter(
    ({ identity }) =>
      identity?.transport === "local" && identity.profile === profile,
  );
  return own.length === 1 ? own[0] : undefined;
};

/**
 * The release the updater deferred because this machine's own Node was busy,
 * and since when: the record of the Node `node.update.check` names. Nothing
 * when the updater waits for none, has no state file, or no single record
 * fits the Node. A state file it cannot read fails, as it does for an overview.
 */
export const readWaiting = (
  files: UpdaterFiles,
  profile: string,
): Effect.Effect<
  undefined | UpdaterWaiting,
  RemoteInstallError,
  FileSystem.FileSystem
> =>
  Effect.map(
    readListing(files),
    ({ nodes }) => ownEntry(nodes, profile)?.waiting,
  );

export const readCheck = (
  files: UpdaterFiles,
  profile: string,
): Effect.Effect<UpdaterCheck, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const { nodes, ...listing } = yield* readListing(files);
    const policy = yield* readPolicyWith(files);
    const now = yield* Clock.currentTimeMillis;
    const entry = ownEntry(nodes, profile);
    const requested = entry?.requested;
    return {
      ...listing,
      channel: listing.available?.channel ?? "canary",
      ...(entry === undefined ? {} : { node: entry.view.name }),
      policy,
      ...(requested !== undefined &&
      stillHolds(requested, listing.available?.version, now)
        ? { requested }
        : {}),
    };
  });

/**
 * The records of one profile's updater on this machine. A machine without
 * HOME fails with a reason instead of stopping the caller.
 */
export const readHostListing = (
  profile: string,
): Effect.Effect<UpdaterListing, RemoteInstallError, FileSystem.FileSystem> =>
  updaterFilesOf(profile).pipe(
    Effect.catchDefect(() =>
      Effect.fail(
        new RemoteInstallError({
          code: "blocked",
          message: "HOME is not set, so the updater's files cannot be found.",
        }),
      ),
    ),
    Effect.flatMap(readListing),
  );

export const pauseWith = (
  files: UpdaterFiles,
  reason: string,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  pauseUpdates(files.pause, reason);

export const resumeWith = (
  files: UpdaterFiles,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  resumeUpdates(files.pause);

const refused = (
  message: string,
  code: "blocked" | "not_installed" = "blocked",
) => Effect.fail(new RemoteInstallError({ code, message }));

/** The state key of the one Node record that carries `name`, with the version it leaves. `what` names the change a refusal is about. */
const candidateOf = (
  state: UpdaterState,
  name: string,
  what: "an update" | "a rollback",
) => {
  const keys = Object.keys(state.nodes).filter((key) => nameOf(key) === name);
  const [key] = keys;
  if (key === undefined)
    return refused(
      `The updater has no record of a Node named ${name}.`,
      "not_installed",
    );
  if (keys.length > 1)
    return refused(
      `The updater state holds more than one record named ${name}; check update-state.json.`,
    );
  const node = state.nodes[key];
  if (node?.version === undefined)
    return refused(
      `The updater has not recorded a version for Node ${name} yet.`,
      "not_installed",
    );
  if (node.repair !== undefined)
    return refused(
      `Node ${name} has an open repair; resolve it before ${what}.`,
    );
  if (state.attempts?.[key] !== undefined)
    return refused(`An install is under way on Node ${name}.`);
  return Effect.succeed({ from: node.version, key });
};

/** The version a rollback of `name` leaves. Fails for a Node the updater cannot take back. */
export const rollbackSource = (
  files: UpdaterFiles,
  name: string,
): Effect.Effect<string, RemoteInstallError, FileSystem.FileSystem> =>
  readState(files.state).pipe(
    Effect.flatMap((state) => candidateOf(state, name, "a rollback")),
    Effect.map(({ from }) => from),
  );

/**
 * Records the request to take `name` back from `from`, which the next updater
 * run carries out. It writes under the updater's lock, so a run in progress
 * never overwrites it, and it refuses a Node that no longer runs `from` by the
 * updater's own record. The same request twice is the request once.
 */
export const requestRollback = (
  files: UpdaterFiles,
  name: string,
  from: string,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  withUpdateLock(
    lockPathOf(files.state),
    Effect.gen(function* () {
      const state = yield* readState(files.state);
      const found = yield* candidateOf(state, name, "a rollback");
      if (found.from !== from)
        return yield* refused(
          `Node ${name} runs ${found.from} now, not ${from}; preview the rollback again.`,
        );
      yield* writeState(
        files.state,
        withNode(state, found.key, { rollback: { from } }),
      );
    }),
  );

/**
 * The file a request creates beside the state to wake the updater. A path unit
 * watches it and the updater's service removes it as it starts; the state file
 * cannot serve, because every run rewrites it.
 */
export const doorbellPathOf = (stateFile: string): string =>
  join(dirname(stateFile), DOORBELL_FILE);

/** What an update of one Node moves between: the version it runs and the release the updater found. */
export type UpdaterApply = {
  readonly from: string;
  readonly to: string;
};

/** Why the Node cannot make the move from `from` to the release `to` now, or nothing when it can. */
const unfitBecause = (
  record: NodeState | undefined,
  name: string,
  { from, to }: UpdaterApply,
): string | undefined => {
  if (record?.rollback !== undefined)
    return `A rollback of Node ${name} waits for the next updater run; ask for the update after it.`;
  if (from === to) return `Node ${name} already runs ${to}.`;
  if (movesBackOrUnclear(to, from))
    return `${to} does not follow the ${from} that Node ${name} runs on one channel, so the updater will not install it.`;
  if (record?.failed !== to) return undefined;
  return record.held?.version === to
    ? `The updater holds ${to} for Node ${name}: ${record.held.reason}`
    : `Node ${name} rolled ${to} back earlier, so the updater will not install it again.`;
};

/**
 * The update a Node can take now, or the reason it cannot. A pause wins, so
 * the check starts there. It then refuses when it cannot read the policy file,
 * the updater has recorded no release, the updater has no usable record of the
 * Node, a confirmed rollback of the Node waits for the next run (that run
 * would carry the rollback out and drop the request), the Node already runs
 * that release, the release does not follow the Node's own on one channel (the
 * run would refuse it), or the Node rolled that release back earlier.
 */
const applyTargetOf = (
  files: UpdaterFiles,
  state: UpdaterState,
  name: string,
) =>
  Effect.gen(function* () {
    if ((yield* readPaused(files)).paused)
      return yield* refused("Updates are paused; resume updates first.");
    if ((yield* readPolicyWith(files)).unreadable === true)
      return yield* refused(
        "The update policy file cannot be read; set the policy again first.",
      );
    const { available, nodes } = state;
    if (available === undefined)
      return yield* refused(
        "The updater has not recorded a release yet; wait for its next run.",
      );
    const found = yield* candidateOf(state, name, "an update");
    const move = { from: found.from, to: available.version };
    const unfit = unfitBecause(nodes[found.key], name, move);
    return unfit === undefined
      ? { ...move, key: found.key }
      : yield* refused(unfit);
  });

/** The versions an update of `name` moves between. Fails for a Node the updater cannot update now. */
export const applySource = (
  files: UpdaterFiles,
  name: string,
): Effect.Effect<UpdaterApply, RemoteInstallError, FileSystem.FileSystem> =>
  readState(files.state).pipe(
    Effect.flatMap((state) => applyTargetOf(files, state, name)),
    Effect.map(({ from, to }) => ({ from, to })),
  );

/**
 * Records the request to install `to` on `name`, which the next updater run
 * carries out, and rings the doorbell. It writes under the updater's lock, so a
 * run in progress never overwrites it, and it refuses once the Node, the
 * release or the pause no longer match what the person saw. It rings after it
 * released the lock, so the run the ring starts can take it. The same request
 * twice is the request once; a failed ring leaves the request for the timer.
 */
export const requestApply = (
  files: UpdaterFiles,
  name: string,
  { from, to }: UpdaterApply,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  withUpdateLock(
    lockPathOf(files.state),
    Effect.gen(function* () {
      const state = yield* readState(files.state);
      const found = yield* applyTargetOf(files, state, name);
      if (found.from !== from || found.to !== to)
        return yield* refused(
          `Node ${name} runs ${found.from} and the updater found ${found.to}, not ${from} and ${to}; preview the update again.`,
        );
      const at = yield* Clock.currentTimeMillis;
      yield* writeState(
        files.state,
        withNode(state, found.key, { requested: { at, version: to } }),
      );
      return at;
    }),
  ).pipe(
    Effect.flatMap((at) =>
      writePrivateFile(doorbellPathOf(files.state), `${String(at)}\n`).pipe(
        Effect.ignore,
      ),
    ),
  );
