import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  failure,
  launchFailed,
  type LocalNodeLaunchError,
  NODE_EXECUTABLE,
  profileArguments,
} from "../node-executable/index.js";

/** `launchctl` and `systemctl` each get 30 s from `maia-node service start`. */
const SERVICE_DEADLINE = "35 seconds";
const EXIT_USAGE = 64;
/** The longest stderr text of a refusal this command passes on. */
const MAX_RELAYED_TEXT = 900;

/** Asks `maia-node` to start the profile's background service, if the profile has one. */
export const serviceStartArguments = (profile?: string): readonly string[] => [
  "service",
  "start",
  ...profileArguments(profile),
  "--json",
];

const text = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(Stream.decodeText(), Stream.mkString);

/**
 * The part of the `--json` answer of `maia-node service start` that this
 * command reads. A release before the `version` field reports none.
 */
const decodeStarted = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({
        installed: Schema.Boolean,
        version: Schema.optionalKey(Schema.String),
      }),
    }),
  ),
);
/** What `maia-node service start` found: a service, or the version of the `maia-node` that answered. */
type ServiceAnswer = {
  readonly installed: boolean;
  readonly version?: string;
};

/** The sentence of a `--json` refusal, which names the command to run by hand. */
const decodeRefusal = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
  ),
);

const TOO_OLD = `The '${NODE_EXECUTABLE}' on the PATH predates 'maia-node service start', so this command cannot tell whether a background service owns the Node, and starts none beside it. Update maia-node, or start the Node yourself: ${NODE_EXECUTABLE}`;

const byHand = (profile: string | undefined) =>
  `${NODE_EXECUTABLE} service start${profile === undefined ? "" : ` --profile ${profile}`}`;

/**
 * The plain text a `maia-node` refusal printed, such as a `config.toml`
 * setting it cannot use, without its JSON log records; none when empty.
 */
const plainText = (stderr: string): string | undefined => {
  const text = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("{"))
    .join("\n");
  if (text === "") return undefined;
  return text.length > MAX_RELAYED_TEXT
    ? `${text.slice(0, MAX_RELAYED_TEXT)}…`
    : text;
};

/** Why a service start failed, as `maia-node` said it, or where to look. */
const serviceRefusal = (profile: string | undefined, stderr: string) =>
  decodeRefusal(stderr).pipe(
    Effect.match({
      onFailure: () => {
        const text = plainText(stderr);
        return text === undefined
          ? `The Node's background service did not start; run '${byHand(profile)}' to see why.`
          : `The Node did not start: ${text}`;
      },
      onSuccess: ({ error }) =>
        `The Node's background service did not start: ${error.message}`,
    }),
  );

/**
 * What a finished `maia-node service start --json` says: whether the
 * profile has a background service (its manager now runs it or already did)
 * and the version of the `maia-node` that answered. An answer this command
 * cannot read fails closed and starts nothing.
 */
const serviceAnswer = (
  profile: string | undefined,
  [stdout, stderr, code]: readonly [string, string, number],
): Effect.Effect<ServiceAnswer, LocalNodeLaunchError> => {
  if (code === EXIT_USAGE) return Effect.fail(failure(TOO_OLD));
  if (code !== 0)
    return serviceRefusal(profile, stderr).pipe(
      Effect.flatMap((message) => Effect.fail(failure(message))),
    );
  return decodeStarted(stdout).pipe(
    Effect.map(({ result }) => result),
    Effect.mapError(() =>
      failure(
        `The answer of '${byHand(profile)}' was unreadable, so this command starts no Node beside a service that may own it.`,
      ),
    ),
  );
};

/** The pipes of the `service start` probe. */
const SERVICE_PIPES = {
  extendEnv: true,
  stderr: "pipe",
  stdin: "ignore",
  stdout: "pipe",
} as const;

/**
 * The probe's environment: the group's `--profile` names its target, so
 * `MAIA_PROFILE` names the profile whose settings `maia-node` reads.
 */
const serviceEnvironment = (profile: string | undefined) =>
  profile === undefined ? {} : { env: { ["MAIA_PROFILE"]: profile } };

/**
 * Asks `maia-node service start` to start the profile's background service,
 * and reads its answer with `serviceAnswer`.
 */
export const startedService = (profile: string | undefined) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(
      NODE_EXECUTABLE,
      serviceStartArguments(profile),
      { ...SERVICE_PIPES, ...serviceEnvironment(profile) },
    );
    return yield* Effect.all(
      [
        text(handle.stdout),
        text(handle.stderr),
        Effect.map(handle.exitCode, Number),
      ],
      { concurrency: "unbounded" },
    );
  }).pipe(
    Effect.scoped,
    Effect.mapError(launchFailed),
    Effect.flatMap((answer) => serviceAnswer(profile, answer)),
    Effect.timeoutOrElse({
      duration: SERVICE_DEADLINE,
      orElse: () =>
        Effect.fail(
          failure(
            `The Node's background service did not answer within ${SERVICE_DEADLINE}.`,
          ),
        ),
    }),
  );
