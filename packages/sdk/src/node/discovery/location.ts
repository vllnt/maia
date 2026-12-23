import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  currentLocalNodeStateRoot,
  type LocalNodeProfileLocation,
  resolveCurrentLocalNodeProfileLocation,
} from "@maiaos/protocol/node-profile";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { DEFAULT_PROFILE, readProfileConfig } from "../../config/index.js";

import { type LocalNodeTransportError, makeTransportError } from "./failure.js";

const profileLocation = (
  profile: string | undefined,
  runtimeRoot?: string,
): Effect.Effect<LocalNodeProfileLocation, LocalNodeTransportError> =>
  Effect.try({
    catch: () =>
      makeTransportError(
        "profile_invalid",
        "The Maia local profile could not be resolved.",
      ),
    try: () =>
      resolveCurrentLocalNodeProfileLocation({
        profile: profile ?? DEFAULT_PROFILE,
        ...(runtimeRoot === undefined
          ? {}
          : { runtimeRootOverride: runtimeRoot }),
      }),
  });

/**
 * The folder that holds the profile's Node files, decided once: an explicit
 * root, else `runtime.root` of the profile's `config.toml`, else none, the
 * platform folders. An invalid profile name fails before discovery reads its
 * `config.toml`; a `config.toml` that discovery cannot read or decode fails
 * here, before discovery reads any Node file or asks any Node.
 */
const resolveRuntimeRoot = (
  options: NodeApiDiscoveryOptions,
): Effect.Effect<string | undefined, LocalNodeTransportError> =>
  options.runtimeRootOverride === undefined
    ? profileLocation(options.profile).pipe(
        Effect.andThen(
          readProfileConfig(options.profile ?? DEFAULT_PROFILE).pipe(
            Effect.map(({ config }) => config.runtime.root),
            Effect.provide(NodeFileSystem.layer),
            Effect.mapError((cause) =>
              makeTransportError(
                "profile_invalid",
                "The Maia profile's config.toml could not be read.",
                cause,
              ),
            ),
          ),
        ),
      )
    : Effect.succeed(options.runtimeRootOverride);

export const resolveDiscoveryLocation = Effect.fn(
  "LocalNodeDiscovery.resolveLocation",
)(function* (
  options: NodeApiDiscoveryOptions,
): Effect.fn.Return<LocalNodeProfileLocation, LocalNodeTransportError> {
  const runtimeRoot = yield* resolveRuntimeRoot(options);
  return yield* profileLocation(options.profile, runtimeRoot);
});

/** Where this machine's Node keeps a profile's files: `runtime.root` keeps them all in `runtime`. */
export type LocalNodeFolders = {
  /** The socket, descriptor and token discovery reads. */
  readonly runtime: string;
  /** The database. */
  readonly state: string;
};

/**
 * The folders of the profile's Node, so a person sees where the CLI looks
 * for it; none when the profile or root is invalid.
 */
export const localNodeFolders = (
  options: NodeApiEffectDiscoveryOptions,
): Effect.Effect<LocalNodeFolders | undefined> =>
  Effect.gen(function* () {
    const runtimeRoot = yield* resolveRuntimeRoot(options);
    const location = yield* profileLocation(options.profile, runtimeRoot);
    const xdgState = yield* Config.option(Config.String("XDG_STATE_HOME"));
    const stateRoot = currentLocalNodeStateRoot(
      Option.getOrUndefined(xdgState),
    );
    return {
      runtime: location.runtimeDirectory,
      state:
        runtimeRoot === undefined
          ? join(stateRoot, location.profileHash)
          : location.runtimeDirectory,
    };
  }).pipe(Effect.orElseSucceed(() => void 0));

/** Discovery options for an Effect program, which cancels by interruption. */
export type NodeApiEffectDiscoveryOptions = Omit<
  NodeApiDiscoveryOptions,
  "signal"
>;

export type LocalNodeDiscoveryOptions = {
  /**
   * An exact Node origin that replaces the descriptor's: the loopback origin or
   * a private-network reach origin (D-230). Discovery still reads the
   * profile's descriptor and credential, and the Node's identity still has to
   * match. An origin that fails the endpoint schema fails as
   * `endpoint_invalid` before any request. The identity check runs on the
   * first answer, so the bearer has already reached that origin in cleartext
   * (D-238): name an origin you trust. The plain operator bearer is the one
   * credential that leaves loopback; a Session credential, the coordinator mark
   * and an Invocation attachment never do.
   */
  readonly origin?: string;
  /** `coordinator` for an external coordinator's requests (`maia mcp`). */
  readonly principal?: "coordinator";
  /** The profile whose Node to reach; `default` when omitted. */
  readonly profile?: string;
  /**
   * The folder that holds the profile's Node files. When omitted, discovery
   * reads `runtime.root` of the profile's `config.toml`, and with none set
   * there, uses the platform folders.
   */
  readonly runtimeRootOverride?: string;
  readonly signal?: AbortSignal;
};

export type NodeApiDiscoveryOptions = LocalNodeDiscoveryOptions;
