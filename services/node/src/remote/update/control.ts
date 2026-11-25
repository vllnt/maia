import { DateTime, Effect, FileSystem } from "effect";

import {
  defaultPauseFile,
  pauseUpdates,
  RemoteInstallError,
  resumeUpdates,
} from "../install/index.js";

import { lockPathOf, withUpdateLock } from "./lock.js";
import {
  policyPathOf,
  type PolicyReading,
  readPolicy,
  type UpdatePolicy,
  writePolicy,
} from "./policy.js";
import {
  defaultStateFile,
  identityOfKey,
  type NodeIdentity,
  readState,
  type UpdaterState,
  withNode,
  writeState,
} from "./state.js";

const REASON_LIMIT = 256;
const REPAIR_LIMIT = 2048;
/** The most Nodes an overview lists, as the protocol bounds it. */
const NODE_LIMIT = 64;

/** The files of the updater on this machine: its pause flag and its state. */
export type UpdaterFiles = {
  readonly pause: string;
  readonly state: string;
};

export const defaultUpdaterFiles: Effect.Effect<UpdaterFiles> = Effect.zipWith(
  defaultPauseFile,
  defaultStateFile,
  (pause, state) => ({ pause, state }),
);

/** What the updater remembers about one Node it maintains. */
export type UpdaterNodeView = {
  readonly failed?: string;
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

/** One record of the updater with the identity its state key carries; a key `stateKey` did not write has none. */
export type UpdaterNodeEntry = {
  readonly identity?: NodeIdentity;
  readonly view: UpdaterNodeView;
};

/** The release the updater's last run found on its channel, and when (ISO time). */
export type UpdaterAvailable = {
  readonly channel: string;
  readonly checkedAt: string;
  readonly version: string;
};

/** Every record of the updater, which an overview cuts to its bound. */
export type UpdaterListing = {
  readonly available?: UpdaterAvailable;
  readonly nodes: readonly UpdaterNodeEntry[];
  readonly paused: boolean;
  readonly reason?: string;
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

const nameOf = (key: string): string => key.split("|", 1)[0] ?? key;

const viewOf = (state: UpdaterState, key: string): UpdaterNodeView => {
  const node = state.nodes[key];
  const installing = state.attempts?.[key];
  return {
    ...(node?.failed === undefined ? {} : { failed: node.failed }),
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

const entryOf = (state: UpdaterState, key: string): UpdaterNodeEntry => {
  const identity = identityOfKey(key);
  return {
    ...(identity === undefined ? {} : { identity }),
    view: viewOf(state, key),
  };
};

/** The pause flag and every Node the updater has a record of, by key. */
export const readListing = (
  files: UpdaterFiles,
): Effect.Effect<UpdaterListing, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const [pause, state] = yield* Effect.all([
      readPause(files.pause),
      readState(files.state),
    ]);
    const keys = [
      ...new Set([
        ...Object.keys(state.nodes),
        ...Object.keys(state.attempts ?? {}),
      ]),
    ].toSorted();
    const { available } = state;
    return {
      ...pause,
      ...(available === undefined
        ? {}
        : {
            available: {
              ...available,
              checkedAt: DateTime.formatIso(
                DateTime.makeUnsafe(available.checkedAt),
              ),
            },
          }),
      nodes: keys.map((key) => entryOf(state, key)),
    };
  });

/** The pause flag and, for each Node the updater has a record of (the first 64 by name), what it remembers. */
export const readOverview = (
  files: UpdaterFiles,
): Effect.Effect<UpdaterOverview, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.map(readListing(files), ({ available: _found, nodes, ...rest }) => ({
    ...rest,
    nodes: nodes.slice(0, NODE_LIMIT).map(({ view }) => view),
  }));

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
 * none when no record or more than one fits.
 */
export type UpdaterCheck = {
  readonly available?: UpdaterAvailable;
  readonly channel: string;
  readonly node?: string;
  readonly paused: boolean;
  readonly policy: PolicyReading;
  readonly reason?: string;
};

export const readCheck = (
  files: UpdaterFiles,
  profile: string,
): Effect.Effect<UpdaterCheck, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.zipWith(
    readListing(files),
    readPolicyWith(files),
    ({ nodes, ...listing }, policy) => {
      const own = nodes.filter(
        ({ identity }) =>
          identity?.transport === "local" && identity.profile === profile,
      );
      const [entry] = own;
      return {
        ...listing,
        channel: listing.available?.channel ?? "canary",
        ...(own.length === 1 && entry !== undefined
          ? { node: entry.view.name }
          : {}),
        policy,
      };
    },
  );

/**
 * The updater's records on this machine, read from its default files. A
 * machine without HOME fails with a reason instead of stopping the caller.
 */
export const readHostListing: Effect.Effect<
  UpdaterListing,
  RemoteInstallError,
  FileSystem.FileSystem
> = defaultUpdaterFiles.pipe(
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

/** The state key of the one Node record that carries `name`, with the version it leaves. */
const candidateOf = (state: UpdaterState, name: string) => {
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
      `Node ${name} has an open repair; resolve it before a rollback.`,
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
    Effect.flatMap((state) => candidateOf(state, name)),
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
      const found = yield* candidateOf(state, name);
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
