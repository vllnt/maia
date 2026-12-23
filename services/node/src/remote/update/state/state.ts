import { dirname, join } from "node:path";

import { Effect, FileSystem, Option, type PlatformError, Schema } from "effect";

import { DEFAULT_INSTALL_ROOT } from "../../host/index.js";
import {
  RemoteInstallError,
  UPDATER_FILES,
  updaterDirectoryOf,
} from "../../install/index.js";
import { nodeProfile, type UpdaterNode } from "../config/index.js";

import { requireTrustedPath } from "./lock.js";

const MAX_STATE_BYTES = 64 * 1024;
const STATE_MODE = 0o600;

/**
 * Epoch milliseconds from 1970 to the end of year 9999. The updater writes
 * clock times, so an earlier one is corruption; a later one has no
 * 4-digit-year ISO form, which every time a client reads must have (the
 * protocol's recorded-at schema).
 */
const epochMillisSchema = Schema.Number.check(
  Schema.isBetween({
    maximum: Date.UTC(9999, 11, 31, 23, 59, 59, 999),
    minimum: 0,
  }),
);

/**
 * What the updater remembers per Node: the version it last saw or put there,
 * when that became true and the process that ran it (a new process means a
 * restart), plus a version the Node rolled back, which the updater never
 * tries twice. `watch` names the update whose crashes still count. `repair` is a failed install that left the Node possibly down:
 * the target and the failure with its remedy, kept until the Node is ready.
 * `rollback` is a person's confirmed request to take the Node back from
 * `from`; the next run carries it out and closes it. `requested` is a person's
 * confirmed request to install a release now.
 */
const nodeStateSchema = Schema.Struct({
  /**
   * The release a run deferred as busy and when the first such run did, in
   * epoch milliseconds. It starts the count of `busyRestartMinutes` and ends
   * when the Node reaches the release, the target changes or the Node rolls back.
   */
  busy: Schema.optionalKey(
    Schema.Struct({ since: epochMillisSchema, version: Schema.String }),
  ),
  failed: Schema.optionalKey(Schema.String),
  /**
   * Why the updater holds a release it never started to install. An older
   * updater held a release that would migrate the profile's data. It
   * explains `failed` while both name the same version.
   */
  held: Schema.optionalKey(
    Schema.Struct({ reason: Schema.String, version: Schema.String }),
  ),
  instanceId: Schema.optionalKey(Schema.String),
  reachedAt: Schema.optionalKey(epochMillisSchema),
  repair: Schema.optionalKey(Schema.Struct({ text: Schema.String })),
  /**
   * The release a person asked to install now and when, in epoch
   * milliseconds. It lifts the update policy's hold on this Node for that one
   * install, and no other rule. It ends when the Node reaches the release, a
   * run fails for the Node or rolls the install back, the channel names another
   * release, or a day has passed.
   */
  requested: Schema.optionalKey(
    Schema.Struct({ at: epochMillisSchema, version: Schema.String }),
  ),
  rollback: Schema.optionalKey(Schema.Struct({ from: Schema.String })),
  version: Schema.optionalKey(Schema.String),
  /** The version an update put there, until its soak ends clean or it rolls back after a crash loop. */
  watch: Schema.optionalKey(Schema.String),
});

/**
 * What the updater remembers about the web app of this machine; it never
 * touches a Node's record. `live` is the release the swap program last
 * reported live and the time of the run that first saw it there (epoch
 * milliseconds). `none` is a release found to ship no web app. `failure` is the last failed
 * step: the release it tried, when, one sentence on why and the count of
 * failed steps for that release in a row. A release whose count reached the
 * cap stays untried until the local Node runs another one.
 */
const webStateSchema = Schema.Struct({
  failure: Schema.optionalKey(
    Schema.Struct({
      at: epochMillisSchema,
      attempts: Schema.Number,
      text: Schema.String,
      version: Schema.String,
    }),
  ),
  live: Schema.optionalKey(
    Schema.Struct({ at: epochMillisSchema, version: Schema.String }),
  ),
  none: Schema.optionalKey(Schema.String),
});

/**
 * `attempts` names the version an install is moving each Node to. The run
 * writes it before the install touches the Node and clears it afterwards, so
 * a run that dies midway leaves a record the next run reconciles.
 */
export const updaterStateSchema = Schema.Struct({
  attempts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /**
   * The release the channel named at the last run that resolved one, and when
   * (epoch milliseconds). Every run records it, whatever the update policy;
   * `node.update.check` reads it.
   */
  available: Schema.optionalKey(
    Schema.Struct({
      channel: Schema.String,
      checkedAt: epochMillisSchema,
      version: Schema.String,
    }),
  ),
  nodes: Schema.Record(Schema.String, nodeStateSchema),
  web: Schema.optionalKey(webStateSchema),
});

export type NodeState = typeof nodeStateSchema.Type;
export type UpdaterState = typeof updaterStateSchema.Type;
export type WebState = typeof webStateSchema.Type;

/** The web record of a machine whose updater has not run a web step yet. */
export const noWeb: WebState = {};

/** One profile's update state, beside its pause flag in the profile's updater folder. */
export const stateFileOf = (
  profile: string,
): Effect.Effect<string, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.map(updaterDirectoryOf(profile), (folder) =>
    join(folder, UPDATER_FILES.state),
  );

export const EMPTY_STATE: UpdaterState = { nodes: {} };

const decodeState = Schema.decodeUnknownEffect(
  Schema.fromJsonString(updaterStateSchema),
);
const encodeState = Schema.encodeSync(
  Schema.fromJsonString(updaterStateSchema),
);

const unusable = (reason: string, repair = "repair or remove it") =>
  new RemoteInstallError({
    code: "blocked",
    message: `The updater state file (update-state.json in the Maia state directory) ${reason}; ${repair}.`,
  });

/**
 * Fails unless the state file is a real file of this user that no one else can
 * write: a run carries out the requests the file holds. The failure names no
 * path, as every failure of the state file does, and puts `chmod 600` before
 * removal, which loses the rollback and repair records. Gives none when
 * nothing is at the path; a link, dangling or not, fails, so no read goes
 * through a link.
 */
const requireOwnFile = (file: string) =>
  requireTrustedPath({
    label: "The updater state file",
    path: file,
    type: "File",
  }).pipe(
    Effect.map(Option.some),
    Effect.catchTag("RemoteInstallError", () =>
      Effect.fail(
        unusable(
          "must be a real file that you own and no one else can write",
          "if it is a link, put the file itself in its place; if you own it, run 'chmod 600' on it; remove it only if that fails, because removing it loses the rollback and repair records",
        ),
      ),
    ),
    Effect.catchTag("PlatformError", (error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeedNone
        : Effect.fail(error),
    ),
  );

/**
 * The saved state, or empty when no file exists. A file that is unreadable,
 * oversized or invalid fails the run: reading it as empty would forget which
 * releases rolled back and which installs were under way. So does a file that
 * is a link, dangling or not, belongs to another user or that the group or
 * others can write.
 */
export const readState = (
  file: string,
): Effect.Effect<UpdaterState, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const found = yield* requireOwnFile(file);
    if (Option.isNone(found)) return EMPTY_STATE;
    if (Number(found.value.size) > MAX_STATE_BYTES) {
      return yield* Effect.fail(unusable("is larger than 64 KiB"));
    }
    return yield* fileSystem.readFileString(file).pipe(
      Effect.flatMap(decodeState),
      Effect.mapError(() => unusable("is invalid")),
    );
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(unusable("cannot be read")),
    ),
  );

/**
 * Writes a text through a temporary file and a rename, so a crash never leaves
 * half a file. The file belongs to its owner alone whatever the umask. The
 * write creates its temporary file new: when anything is already at that
 * path, a link included, the write fails and leaves the file untouched. When
 * a later step fails, the call deletes the temporary file it created, so a
 * long-running process can write again once the cause clears.
 */
export const writePrivateFile = (
  file: string,
  text: string,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.makeDirectory(dirname(file), { recursive: true });
    const temporary = `${file}.${String(process.pid)}.tmp`;
    const removeOwnTemporary = (error: PlatformError.PlatformError) =>
      error.reason._tag === "AlreadyExists"
        ? Effect.void
        : fileSystem.remove(temporary).pipe(Effect.ignore);
    yield* Effect.gen(function* () {
      yield* fileSystem.writeFileString(temporary, text, {
        flag: "wx",
        mode: STATE_MODE,
      });
      yield* fileSystem.chmod(temporary, STATE_MODE);
      yield* fileSystem.rename(temporary, file);
    }).pipe(Effect.tapError(removeOwnTemporary));
  });

/** Replaces the updater's state file whole, as `writePrivateFile` writes. */
export const writeState = (
  file: string,
  state: UpdaterState,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  writePrivateFile(file, `${encodeState(state)}\n`).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(unusable("cannot be written")),
    ),
  );

export const withNode = (
  state: UpdaterState,
  name: string,
  node: NodeState,
): UpdaterState => ({
  ...state,
  nodes: { ...state.nodes, [name]: { ...state.nodes[name], ...node } },
});

/**
 * The key of a Node's records: its name with its transport (`local` or
 * `ssh:<destination>`), root and profile. The destination is the exact string
 * given to ssh, because ssh reads its user, case and trailing dot as they
 * stand; any respelling is another Node and fails closed as an orphan.
 */
export const stateKey = (node: UpdaterNode): string =>
  [
    node.name,
    "host" in node ? `ssh:${node.host}` : "local",
    node.root ?? DEFAULT_INSTALL_ROOT,
    nodeProfile(node),
  ].join("|");

/** The parts of a Node's key besides its name: its transport, root and profile. */
export type NodeIdentity = {
  readonly profile: string;
  readonly root: string;
  /** `local`, or `ssh:<destination>` as the config spelled it. */
  readonly transport: string;
};

/** The identity a key names, or undefined for a key `stateKey` did not write. */
export const identityOfKey = (key: string): NodeIdentity | undefined => {
  const [, transport, root, profile, ...extra] = key.split("|");
  return transport === undefined ||
    root === undefined ||
    profile === undefined ||
    extra.length > 0
    ? undefined
    : { profile, root, transport };
};

/**
 * Closes the Node's repair record and gives its text. Fails when none is
 * open, so a mistyped name never looks like a repair.
 */
export const clearRepair = (
  file: string,
  node: UpdaterNode,
): Effect.Effect<string, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const state = yield* readState(file);
    const key = stateKey(node);
    const { repair, ...rest } = state.nodes[key] ?? {};
    if (repair === undefined) {
      return yield* Effect.fail(
        new RemoteInstallError({
          code: "blocked",
          message: `Node ${node.name} has no open repair.`,
        }),
      );
    }
    yield* writeState(file, {
      ...state,
      nodes: { ...state.nodes, [key]: rest },
    });
    return repair.text;
  });

/** The state with an install of `version` under way on the Node. */
export const withAttempt = (
  state: UpdaterState,
  name: string,
  version: string,
): UpdaterState => ({
  ...state,
  attempts: { ...state.attempts, [name]: version },
});

/** The state once no install is under way on the Node. */
export const withoutAttempt = (
  state: UpdaterState,
  name: string,
): UpdaterState => ({
  ...state,
  attempts: Object.fromEntries(
    Object.entries(state.attempts ?? {}).filter(([key]) => key !== name),
  ),
});

/** The state without the Node's rollback request. */
export const withoutRollback = (
  state: UpdaterState,
  key: string,
): UpdaterState => {
  const { rollback: _closed, ...rest } = state.nodes[key] ?? {};
  return { ...state, nodes: { ...state.nodes, [key]: rest } };
};

/** The state without the Node's request to install a release now; the state itself when the Node has none. */
export const withoutRequest = (
  state: UpdaterState,
  key: string,
): UpdaterState => {
  const { requested, ...rest } = state.nodes[key] ?? {};
  return requested === undefined
    ? state
    : { ...state, nodes: { ...state.nodes, [key]: rest } };
};

/** The state without the Node's busy record: the count of its busy deferrals starts over. */
export const withoutBusy = (state: UpdaterState, key: string): UpdaterState => {
  const { busy: _ended, ...rest } = state.nodes[key] ?? {};
  return { ...state, nodes: { ...state.nodes, [key]: rest } };
};

/**
 * The state with `record` merged into the Node's, which names a release a
 * rollback took out as `failed`: the reason an earlier check held a release
 * for stops applying.
 */
export const withRolledBack = (
  state: UpdaterState,
  key: string,
  record: NodeState,
): UpdaterState => {
  const { held: _explained, ...rest } = state.nodes[key] ?? {};
  return { ...state, nodes: { ...state.nodes, [key]: { ...rest, ...record } } };
};

/** The state once the Node's crashes stop counting: its watch has ended. */
export const withoutWatch = (
  state: UpdaterState,
  key: string,
): UpdaterState => {
  const { watch: _ended, ...rest } = state.nodes[key] ?? {};
  return { ...state, nodes: { ...state.nodes, [key]: rest } };
};
