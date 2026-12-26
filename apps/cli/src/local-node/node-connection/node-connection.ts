import type {
  NodeApiEffectDiscoveryOptions,
  SessionNodeApiEffectOptions,
} from "@maiaos/sdk/node/effect";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  CliLocalNodeError,
  discoveryUnavailable,
} from "../node-error/index.js";
import type {
  CliNodeConnector,
  CliNodeOperationsOptions,
  SessionCredentialFile,
} from "../node-operation/index.js";

const testRuntimeRootMissing = () =>
  new Error(
    "In test mode, config.toml in MAIA_HOME must set runtime.root, so no test reaches a real Node.",
  );

/**
 * Discovery options of every command. The SDK's discovery reads
 * `runtime.root` of the profile's `config.toml` itself. In test mode the
 * file must set it, and the options carry the Node origin to prove the suite
 * over a private-network reach listener (D-230). A release build defines
 * `MAIA_RELEASE_BUILD`, which folds this branch away with the names it reads
 * (`scripts/lib/release/release-build.mjs`).
 */
const cliDiscoveryOptions = (
  profile?: string,
): Effect.Effect<NodeApiEffectDiscoveryOptions, unknown> =>
  typeof MAIA_RELEASE_BUILD === "undefined"
    ? Effect.gen(function* () {
        const testMode = yield* Config.option(Config.String("MAIA_TEST_MODE"));
        if (Option.getOrUndefined(testMode) !== "1") return {};
        const runtimeRoot = yield* Effect.promise(
          () => import("./runtime-root.js"),
        ).pipe(
          Effect.flatMap((module) => module.configuredRuntimeRoot(profile)),
        );
        if (runtimeRoot === undefined)
          return yield* Effect.fail(testRuntimeRootMissing());
        const origin = yield* Config.option(
          Config.String("MAIA_CLI_TEST_NODE_ORIGIN"),
        );
        return Option.isSome(origin) ? { origin: origin.value } : {};
      })
    : Effect.succeed({});

/** The SDK's discovery of this machine's Node. */
export const connectLocalNode: CliNodeConnector = (options) =>
  Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
    Effect.flatMap((sdk) => sdk.connectNodeApiEffect(options)),
  );

// The protocol's SESSION_CREDENTIAL_VARIABLE and SESSION_NODE_ORIGIN_VARIABLE.
const SESSION_CREDENTIAL_VARIABLE = "MAIA_SESSION_CREDENTIAL";
const SESSION_NODE_ORIGIN_VARIABLE = "MAIA_NODE_ORIGIN";
// The SDK enforces the same exact loopback origin; this check names the error.
const SESSION_NODE_ORIGIN = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u;

export const sessionLaunchInvalid = () =>
  new CliLocalNodeError({
    error: {
      code: "configuration_invalid",
      message: `${SESSION_CREDENTIAL_VARIABLE} is set without a valid ${SESSION_NODE_ORIGIN_VARIABLE}.`,
      retryable: false,
    },
  });
export const sessionRemoteDenied = () =>
  new CliLocalNodeError({
    error: {
      code: "role_denied",
      message: "A Session credential cannot address another Node with --node.",
      retryable: false,
    },
  });

/** Attached operations use this machine's invocation channel, never a remote Node's. */
export const remoteDiscoveryDenied = () =>
  new CliLocalNodeError({
    error: {
      code: "invalid_argument",
      message: "Attached Session operations cannot run with --node.",
      retryable: false,
    },
  });

export const sessionAttachmentDenied = () =>
  new CliLocalNodeError({
    error: {
      code: "role_denied",
      message: "A Session credential cannot run attached operations.",
      retryable: false,
    },
  });

/** Whether this process holds a Session credential; the Node alone decides what it may do. */
export const holdsSessionCredential: Effect.Effect<boolean> = Effect.map(
  Config.option(Config.String(SESSION_CREDENTIAL_VARIABLE)),
  Option.isSome,
).pipe(Effect.orElseSucceed(() => false));

/**
 * The credential and Node origin of an executor Session's launch
 * environment. With a credential, the CLI acts as that Session and no
 * other: a missing or invalid origin fails closed and never falls back to
 * the operator's profile.
 */
const environmentSessionLaunch: Effect.Effect<
  Option.Option<SessionNodeApiEffectOptions>,
  unknown
> = Effect.gen(function* () {
  const credential = yield* Config.option(
    Config.String(SESSION_CREDENTIAL_VARIABLE),
  );
  const origin = yield* Config.option(
    Config.String(SESSION_NODE_ORIGIN_VARIABLE),
  );
  if (Option.isNone(credential) && Option.isNone(origin)) return Option.none();
  if (
    Option.isNone(credential) ||
    Option.isNone(origin) ||
    !SESSION_NODE_ORIGIN.test(origin.value)
  )
    return yield* Effect.fail(sessionLaunchInvalid());
  return Option.some({ credential: credential.value, origin: origin.value });
});

/** The file's credential, read again for each connection so a rotation takes effect at once. */
const fileSessionLaunch = (file: SessionCredentialFile) =>
  SESSION_NODE_ORIGIN.test(file.origin)
    ? Effect.all([
        Effect.promise(() => import("@maiaos/sdk/node/effect")),
        Effect.promise(
          () => import("@effect/platform-node-shared/NodeFileSystem"),
        ),
      ]).pipe(
        Effect.flatMap(([sdk, nodeFileSystem]) =>
          sdk
            .readSessionCredentialFileEffect(file.path)
            .pipe(Effect.provide(nodeFileSystem.layer)),
        ),
        Effect.map((credential) =>
          Option.some({ credential, origin: file.origin }),
        ),
      )
    : Effect.fail(sessionLaunchInvalid());

export const sessionLaunchOf = (
  file: SessionCredentialFile | undefined,
): Effect.Effect<Option.Option<SessionNodeApiEffectOptions>, unknown> =>
  file === undefined ? environmentSessionLaunch : fileSessionLaunch(file);

export const connectSession = (options: SessionNodeApiEffectOptions) =>
  Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
    Effect.flatMap((sdk) => sdk.connectSessionNodeApiEffect(options)),
  );

/** `error`, or what to report in its place when the SDK names it a failed discovery. */
const explained = (error: unknown, profile: string | undefined) =>
  Effect.map(
    Effect.promise(() => import("@maiaos/sdk/node/effect")),
    (sdk) => {
      const failure = sdk.discoveryFailureOf(error);
      return failure === undefined
        ? error
        : new CliLocalNodeError({
            error: discoveryUnavailable(failure, profile),
            ...(failure.folderUnusable === true
              ? { folderUnusable: true }
              : {}),
            reason: failure.reason,
          });
    },
  );

/** A failed local discovery reports why and what to type; any other failure passes unchanged. */
export const explainingDiscovery =
  (connector: CliNodeConnector): CliNodeConnector =>
  (options) =>
    Effect.catch(connector(options), (error) =>
      Effect.flatMap(explained(error, options.profile), Effect.fail),
    );

export const discoveryOptionsOf = (
  source: CliNodeOperationsOptions["discoveryOptions"],
): Effect.Effect<NodeApiEffectDiscoveryOptions, unknown> => {
  if (source === undefined) return cliDiscoveryOptions();
  return Effect.isEffect(source) ? source : Effect.succeed(source);
};

/** Discovery options of a command: the CLI's environment and its `--profile`. */
export const discoveryOptionsFor = (
  profile: string | undefined,
): Effect.Effect<NodeApiEffectDiscoveryOptions, unknown> =>
  Effect.map(cliDiscoveryOptions(profile), (options) => ({
    ...options,
    ...(profile === undefined ? {} : { profile }),
  }));

/**
 * This machine's Node folders for a person, as text lines: none when the
 * profile or root is invalid. `MAIA_HOME` moves none of them; `runtime.root`
 * in `config.toml` keeps them all in one folder.
 */
export const localNodeFoldersText = (
  profile: string | undefined,
): Effect.Effect<string> =>
  discoveryOptionsFor(profile).pipe(
    Effect.flatMap((options) =>
      Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
        Effect.flatMap((sdk) => sdk.localNodeFolders(options)),
      ),
    ),
    Effect.map((folders) =>
      folders === undefined
        ? ""
        : `  runtime folder (this machine): ${folders.runtime}\n  state folder (this machine): ${folders.state}\n`,
    ),
    Effect.orElseSucceed(() => ""),
  );
