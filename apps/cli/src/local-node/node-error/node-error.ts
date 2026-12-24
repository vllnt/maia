import type { ProtocolError } from "@maiaos/sdk";
import { protocolErrorSchema } from "@maiaos/sdk";
import type { NodeDiscoveryFailure } from "@maiaos/sdk/node/effect";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";

/**
 * A local failure that is already the protocol error the command reports; a
 * failed discovery keeps the SDK's reason beside it.
 */
export class CliLocalNodeError extends Data.TaggedError("CliLocalNodeError")<{
  readonly error: ProtocolError;
  /** The SDK found a folder no Node can ever create (`NodeDiscoveryFailure`). */
  readonly folderUnusable?: true;
  readonly reason?: NodeDiscoveryFailure["reason"];
}> {}

const LOCAL_DEADLINE_ERROR: ProtocolError = {
  code: "deadline_exceeded",
  message: "Local request expired before dispatch.",
  retryable: true,
};
const LOCAL_OUTCOME_UNKNOWN_ERROR: ProtocolError = {
  code: "outcome_unknown",
  message: "Local request outcome unknown.",
  retryable: false,
};
const LOCAL_SATURATED_ERROR: ProtocolError = {
  code: "saturated",
  message: "Local node saturated.",
  retryable: true,
};
/** The SDK refused the Node's answer: the same request gets the same answer, so a retry cannot help. */
const LOCAL_INVALID_RESPONSE_ERROR: ProtocolError = {
  code: "invalid_response",
  message: "The Node's answer did not match the request.",
  retryable: false,
};

const maiaClientErrorCode = (error: unknown): string | undefined => {
  if (
    !(error instanceof Error) ||
    error.name !== "MaiaClientError" ||
    !("code" in error) ||
    typeof error.code !== "string"
  )
    return undefined;
  return error.code;
};

const profileOption = (profile: string | undefined): string =>
  profile === undefined ? "" : ` --profile ${profile}`;

const startNode = (profile: string | undefined): string =>
  `maia-node${profileOption(profile)}`;

/** Starts the Node in the background and waits until it answers ready. */
const startInBackground = (profile: string | undefined): string =>
  `maia${profileOption(profile)} node start`;

/** What to fix when no Node can create its folder: the root the profile names. */
const unusableRoot = (profile: string | undefined): string =>
  `Set runtime.root in the profile's config.toml to a folder Maia can create, then check: maia${profileOption(profile)} doctor`;

/**
 * The one command a person types after a discovery failure, per SDK reason.
 * With nothing running, `maia node start` starts the Node in the background
 * and waits until it answers ready, so the person keeps the terminal. A Node writes its folder, credential and descriptor again on every start,
 * so a restart repairs an unsafe or invalid one, or names why it cannot.
 * A Node that refused the check is running, so the command restarts it.
 */
const nextCommand = (
  reason: NodeDiscoveryFailure["reason"],
  profile: string | undefined,
): string => {
  switch (reason) {
    case "credential_invalid":
    case "discovery_invalid":
    case "node_refused":
      return `Restart the Node: ${startNode(profile)}`;
    case "endpoint_invalid":
    case "profile_invalid":
      return `Check this machine: maia${profileOption(profile)} doctor`;
    case "transport_failed":
      return `Start the Node: ${startInBackground(profile)}`;
  }
};

/**
 * The error of a failed discovery: the SDK's sentence, which names no path
 * and no credential, and one command to type.
 */
export const discoveryUnavailable = (
  failure: NodeDiscoveryFailure,
  profile: string | undefined,
): ProtocolError => ({
  code: "node_unavailable",
  message: `The local Maia node is unavailable: ${failure.message} ${failure.folderUnusable === true ? unusableRoot(profile) : nextCommand(failure.reason, profile)}`,
  retryable: true,
});

/** The `node_unavailable` error a failed local discovery carries, if `error` is one. */
export const discoveryError = (error: unknown): ProtocolError | undefined =>
  error instanceof CliLocalNodeError && error.error.code === "node_unavailable"
    ? error.error
    : undefined;

/** Whether a failed local discovery found a folder no Node can ever create. */
export const discoveryFolderUnusable = (error: unknown): boolean =>
  error instanceof CliLocalNodeError && error.folderUnusable === true;

/** The SDK's reason for a failed local discovery, if `error` is one. */
export const discoveryReason = (
  error: unknown,
): NodeDiscoveryFailure["reason"] | undefined =>
  error instanceof CliLocalNodeError ? error.reason : undefined;

const localOperationError = (code: string): ProtocolError | undefined => {
  if (code === "deadline_exceeded") return LOCAL_DEADLINE_ERROR;
  if (code === "invalid_response") return LOCAL_INVALID_RESPONSE_ERROR;
  if (code === "outcome_unknown") return LOCAL_OUTCOME_UNKNOWN_ERROR;
  if (code === "saturated") return LOCAL_SATURATED_ERROR;
  return undefined;
};

/**
 * What the CLI says for an answer the Node did not write. The SDK builds a
 * `protocol_incompatible` answer when the Node refuses a request this CLI's
 * contract validated: the two run different builds.
 */
const builtAnswerMessage = (code: string): string =>
  code === "protocol_incompatible"
    ? "This CLI and the Node run different builds of Maia, and the Node refused a request it does not know. Update one of them so both run the same release."
    : `The request ended with '${code}'; the Node sent no message of its own.`;

/** The answer inside a failed request, whoever built it. */
const answerOf = (error: unknown): ProtocolError | undefined => {
  const remoteError =
    error instanceof Error && "remoteError" in error
      ? error.remoteError
      : undefined;
  const parsed = protocolErrorSchema.safeParse(remoteError);
  return parsed.success ? parsed.data : undefined;
};

/**
 * The Node's own answer inside a failed request, when the Node gave one. The
 * SDK marks an answer it or its bridge built `synthetic`, and an error of an
 * older SDK copy carries no mark: as the SDK's classifier does, neither
 * counts as the Node's.
 */
export const nodeAnswerOf = (error: unknown): ProtocolError | undefined =>
  Predicate.hasProperty(error, "synthetic") && error.synthetic === false
    ? answerOf(error)
    : undefined;

/**
 * The error a failed connection or operation reports: the Node's own answer
 * when it gave one. An answer the SDK or its bridge built keeps its code and
 * retry advice, with the CLI's own text for its message.
 */
export const operationError = (error: unknown): ProtocolError => {
  if (error instanceof CliLocalNodeError) return error.error;
  const answer = answerOf(error);
  if (answer !== undefined)
    return nodeAnswerOf(error) === undefined
      ? { ...answer, message: builtAnswerMessage(answer.code) }
      : answer;
  const clientErrorCode = maiaClientErrorCode(error);
  if (clientErrorCode === "invalid_request" && error instanceof Error) {
    return {
      code: "invalid_argument",
      message: error.message,
      retryable: false,
    };
  }
  if (clientErrorCode !== undefined) {
    const local = localOperationError(clientErrorCode);
    if (local !== undefined) return local;
  }
  return {
    code: "node_unavailable",
    message:
      "The local Maia node is unavailable: start it with 'maia node start', then retry.",
    retryable: true,
  };
};

export const outcomeCanBeAmbiguous = (error: unknown): boolean =>
  maiaClientErrorCode(error) === "outcome_unknown";

/**
 * Admission refused the request for a moment: the Node's request slots, or
 * the client's own transport, were full. An account's full Session slots or
 * its vendor limit last until a Session ends or the limit resets, so the CLI
 * reports them at once instead of retrying.
 */
export const isBriefSaturation = (error: unknown): boolean => {
  const answer = nodeAnswerOf(error);
  if (answer !== undefined)
    return answer.code === "saturated" && answer.saturation === "admission";
  return maiaClientErrorCode(error) === "saturated";
};

/**
 * Admission refused the request before it ran, so a retry is safe: four more
 * attempts over about 1.5 s, jittered so parallel callers spread out. Each
 * attempt is a new request; its parameters, command ID included, stay the same.
 */
const SATURATION_RETRY = Schedule.exponential("100 millis").pipe(
  Schedule.jittered,
);
const SATURATION_RETRIES = 4;
/** The time a retry leaves its caller to answer after the next backoff. */
const DEADLINE_MARGIN_NANOS = 500_000_000n;

/**
 * Ends the retry once monotonic now, the next backoff and the margin would
 * reach `deadlineAt`; it then fails with its last refusal.
 */
const endingBefore = (deadlineAt: bigint): typeof SATURATION_RETRY =>
  Schedule.fromStep(
    Effect.map(
      Schedule.toStep(SATURATION_RETRY),
      (step) => (now: number, input: unknown) =>
        Effect.flatMap(step(now, input), ([output, backoff]) =>
          Effect.flatMap(Clock.monotonicTimeNanos, (current) =>
            current + Duration.toNanosUnsafe(backoff) + DEADLINE_MARGIN_NANOS >=
            deadlineAt
              ? Cause.done(output)
              : Effect.succeed([output, backoff] as [
                  Duration.Duration,
                  Duration.Duration,
                ]),
          ),
        ),
    ),
  );

/**
 * Retries `attempt` while admission refuses it. `deadlineAt` is the instant,
 * on `Clock.monotonicTimeNanos`, after which the caller stops waiting: with
 * it, the retry stops while the caller can still receive the refusal.
 */
export const retryBriefSaturation = <TValue, TError, TServices>(
  attempt: Effect.Effect<TValue, TError, TServices>,
  deadlineAt?: bigint,
): Effect.Effect<TValue, TError, TServices> =>
  Effect.retry(attempt, {
    schedule:
      deadlineAt === undefined ? SATURATION_RETRY : endingBefore(deadlineAt),
    times: SATURATION_RETRIES,
    while: isBriefSaturation,
  });
