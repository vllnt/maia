import { isAbsolute } from "node:path";

import { Effect, FileSystem, Schema } from "effect";

import {
  DEFAULT_INSTALL_PROFILE,
  DEFAULT_INSTALL_ROOT,
  parseRootSpec,
  PROFILE_PATTERN,
  SSH_HOST_PATTERN,
} from "../../host/index.js";
import { RemoteInstallError } from "../../install/index.js";
import { REGISTRY_PATTERN } from "../fetch/index.js";

const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_NODES = 16;
export const DEFAULT_SOAK_MINUTES = 60;
export const DEFAULT_CRASH_LIMIT = 3;
export const DEFAULT_CRASH_WINDOW_MINUTES = 10;
export const DEFAULT_IDLE_WAIT_MINUTES = 10;
/** The longest idle wait, in minutes: the config's bound and the install contract's. */
export const MAX_IDLE_WAIT_MINUTES = 60;
export const DEFAULT_BUSY_RESTART_MINUTES = 30;

const nodeFields = {
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)),
  profile: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(PROFILE_PATTERN)),
  ),
  root: Schema.optionalKey(Schema.String),
  /**
   * The Node.js that runs the installed release. The updater also runs the
   * staged release's installer with it, so it must run on the machine that
   * runs the updater as well as on the Node's host.
   */
  runtime: Schema.optionalKey(Schema.String),
};

/** A Node the updater maintains: this machine (`local`) or one SSH host. */
const nodeSchema = Schema.Union([
  Schema.Struct({ ...nodeFields, local: Schema.Literal(true) }),
  Schema.Struct({
    ...nodeFields,
    host: Schema.String.check(Schema.isPattern(SSH_HOST_PATTERN)),
  }),
]);

/**
 * The web app served beside the Node of this machine: the swap program that
 * moves it to a release and the folder that holds the unpacked releases. Both
 * are absolute paths without control characters.
 */
const webSchema = Schema.Struct({
  releases: Schema.String,
  swap: Schema.String,
});

/**
 * The updater's config: Nodes in rollout order. The first Node updates as
 * soon as a new release is out; each next Node waits until the one before
 * has run the release for `soakMinutes`.
 */
export const updaterConfigSchema = Schema.Struct({
  /** Minutes a Node may stay busy, counted from the first run that deferred the release as busy, before the update restarts it anyway; 0 never restarts a busy Node. */
  busyRestartMinutes: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ maximum: 1440, minimum: 0 }),
    ),
  ),
  /** The canary channel is the one channel, because Maia ships no other build (D-202). */
  channel: Schema.optionalKey(Schema.Literal("canary")),
  /** Crashes inside `crashWindowMinutes` that send an updated Node back to its last good release. */
  crashLimit: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ maximum: 100, minimum: 2 }),
    ),
  ),
  crashWindowMinutes: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ maximum: 1440, minimum: 1 }),
    ),
  ),
  /** Minutes a Node with a busy Session gets to become idle before its update defers to the next tick; 0 defers at the first busy check. */
  idleWaitMinutes: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ maximum: MAX_IDLE_WAIT_MINUTES, minimum: 0 }),
    ),
  ),
  nodes: Schema.Array(nodeSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_NODES),
  ),
  /** An `https://` registry base; the public npm registry when absent. */
  registry: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(REGISTRY_PATTERN)),
  ),
  soakMinutes: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ maximum: 1440, minimum: 0 }),
    ),
  ),
  /**
   * Opts in to the web step: after a run, the updater puts the web app of the
   * release the local Node runs live. Absent, the updater never touches the web app.
   */
  web: Schema.optionalKey(webSchema),
});

export type UpdaterNode = typeof nodeSchema.Type;
export type UpdaterConfig = typeof updaterConfigSchema.Type;
export type UpdaterWeb = typeof webSchema.Type;

const decodeConfig = Schema.decodeUnknownEffect(
  Schema.fromJsonString(updaterConfigSchema),
);

/** The `web` value of a config as written, so a key it does not know can fail it; the rest of the config keeps ignoring keys it does not know. */
const decodeWrittenWeb = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ web: Schema.optionalKey(Schema.Unknown) }),
  ),
);
const decodeWebKeys = Schema.decodeUnknownEffect(webSchema, {
  onExcessProperty: "error",
});

const invalid = (message: string) =>
  new RemoteInstallError({ code: "artifacts_invalid", message });

const isPlainAbsolute = (path: string): boolean =>
  isAbsolute(path) && !/\p{Cc}/u.test(path);

/** The first thing wrong with a decoded config, or undefined when it holds up. */
const problemWith = (config: UpdaterConfig): string | undefined => {
  if (
    new Set(config.nodes.map(({ name }) => name)).size !== config.nodes.length
  ) {
    return "The updater config repeats a Node name.";
  }
  if (
    config.web !== undefined &&
    !(isPlainAbsolute(config.web.swap) && isPlainAbsolute(config.web.releases))
  ) {
    return "The updater config's web paths must be absolute and free of control characters.";
  }
  const badRoot = config.nodes.find(
    ({ root }) => parseRootSpec(root ?? DEFAULT_INSTALL_ROOT) === undefined,
  );
  return badRoot === undefined
    ? undefined
    : `Node ${badRoot.name} has an invalid root.`;
};

/** Reads the updater config and requires unique Node names and valid roots. */
export const readUpdaterConfig = (
  path: string,
): Effect.Effect<UpdaterConfig, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* fileSystem.stat(path);
    if (Number(info.size) > MAX_CONFIG_BYTES) {
      return yield* Effect.fail(invalid("The updater config is too large."));
    }
    const config = yield* fileSystem.readFileString(path).pipe(
      Effect.tap((text) =>
        decodeWrittenWeb(text).pipe(
          Effect.flatMap(({ web }) =>
            web === undefined ? Effect.void : decodeWebKeys(web),
          ),
        ),
      ),
      Effect.flatMap(decodeConfig),
      Effect.mapError(() => invalid("The updater config is invalid.")),
    );
    const problem = problemWith(config);
    return problem === undefined
      ? config
      : yield* Effect.fail(invalid(problem));
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(invalid("The updater config could not be read.")),
    ),
  );

export const nodeProfile = (node: UpdaterNode): string =>
  node.profile ?? DEFAULT_INSTALL_PROFILE;
export const nodeRootText = (node: UpdaterNode): string =>
  node.root ?? DEFAULT_INSTALL_ROOT;

/**
 * The profile whose updater files a tick uses: the profile of the config's
 * `local` Node, else the one asked for, else `default`. So the updater of a
 * machine writes where that machine's own Node reads (`node.update.*`). It
 * refuses a `--profile` that names another profile than the local Node's.
 */
export const updaterProfileOf = (
  config: UpdaterConfig,
  given: string | undefined,
): Effect.Effect<string, RemoteInstallError> => {
  const local = config.nodes.find((node) => "local" in node);
  if (local === undefined) {
    return Effect.succeed(given ?? DEFAULT_INSTALL_PROFILE);
  }
  const own = nodeProfile(local);
  return given === undefined || given === own
    ? Effect.succeed(own)
    : Effect.fail(
        new RemoteInstallError({
          code: "blocked",
          message: `--profile ${given} differs from profile ${own} of the config's local Node ${local.name}; the updater of a profile updates that profile's own Node.`,
        }),
      );
};
