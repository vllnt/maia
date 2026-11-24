import { Effect, FileSystem, Schema } from "effect";

import {
  DEFAULT_INSTALL_PROFILE,
  DEFAULT_INSTALL_ROOT,
  parseRootSpec,
  PROFILE_PATTERN,
  SSH_HOST_PATTERN,
} from "../host/index.js";
import { RemoteInstallError } from "../install/index.js";

import { REGISTRY_PATTERN } from "./fetch.js";

const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_NODES = 16;
export const DEFAULT_SOAK_MINUTES = 60;
export const DEFAULT_CRASH_LIMIT = 3;
export const DEFAULT_CRASH_WINDOW_MINUTES = 10;
export const DEFAULT_IDLE_WAIT_MINUTES = 10;
export const DEFAULT_BUSY_RESTART_MINUTES = 30;

const nodeFields = {
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)),
  profile: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(PROFILE_PATTERN)),
  ),
  root: Schema.optionalKey(Schema.String),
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
      Schema.isBetween({ maximum: 60, minimum: 0 }),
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
});

export type UpdaterNode = typeof nodeSchema.Type;
export type UpdaterConfig = typeof updaterConfigSchema.Type;

const decodeConfig = Schema.decodeUnknownEffect(
  Schema.fromJsonString(updaterConfigSchema),
);

const invalid = (message: string) =>
  new RemoteInstallError({ code: "artifacts_invalid", message });

/** The first thing wrong with a decoded config, or undefined when it holds up. */
const problemWith = (config: UpdaterConfig): string | undefined => {
  if (
    new Set(config.nodes.map(({ name }) => name)).size !== config.nodes.length
  ) {
    return "The updater config repeats a Node name.";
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
