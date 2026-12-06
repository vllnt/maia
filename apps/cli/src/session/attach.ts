import {
  initialSessionAttachView,
  type ProtocolError,
  protocolErrorSchema,
  sessionAttachCursor,
  type SessionAttachFrame,
} from "@maiaos/sdk";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  jsonLine,
  parseOptions,
  reportError,
  requirePositionals,
  TWO_PHASE_FLAGS,
} from "../command-line/index.js";

import type {
  AttachSessionInput,
  SessionAttachStream,
} from "./attach-client.js";
// The renderer stays out of the output index, which every command loads: it
// reaches the SDK reducer, whose protocol schemas would then load at startup.
import {
  type AttachRenderState,
  finishSessionAttachRender,
  initialAttachRenderState,
  renderSessionAttachFrame,
} from "./attach-render.js";

/** Reattaches that make no progress before the command gives up. */
const MAX_IDLE_REATTACHES = 5;
const REATTACH_BACKOFF = Duration.millis(100);

const NODE_UNAVAILABLE: ProtocolError = {
  code: "node_unavailable",
  message: "The Session stream is unavailable.",
  retryable: true,
};

/** `<epoch>:<sequence>`; an epoch may itself contain colons. */
export const readAttachCursor = (
  value: string | undefined,
): AttachSessionInput["after"] => {
  if (value === undefined) return undefined;
  const separator = value.lastIndexOf(":");
  const epoch = value.slice(0, separator);
  const sequence = value.slice(separator + 1);
  if (
    separator <= 0 ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(epoch) ||
    !/^(?:0|[1-9]\d{0,15})$/u.test(sequence) ||
    !Number.isSafeInteger(Number(sequence))
  )
    throw new CliArgumentError(
      "Option '--after' must be '<epoch>:<sequence>' from a previous attach.",
    );
  return { epoch, sequence: Number(sequence) };
};

type Attachment = {
  readonly context: CommandContext;
  readonly follow: boolean;
  readonly sessionId: string;
  readonly state: Ref.Ref<AttachRenderState>;
};

const writeFrame = (attachment: Attachment, frame: SessionAttachFrame) =>
  Ref.modify(attachment.state, (state) => {
    const rendered = renderSessionAttachFrame(state, frame);
    return [rendered.text, rendered.state] as const;
  }).pipe(
    Effect.map((text) => {
      const { io, json } = attachment.context;
      if (json) io.stdout(jsonLine(frame));
      else if (text.length > 0) io.stdout(text);
    }),
  );

/**
 * Why a failed stream ends the command, or undefined when it reattaches. A
 * lost stream or link is a transport failure with no refusal behind it; any
 * other failure is final and keeps its own code.
 */
const finalFailure = (failure: unknown): ProtocolError | undefined => {
  if (!(failure instanceof Error) || !("code" in failure)) return undefined;
  const remote = protocolErrorSchema.safeParse(
    "remoteError" in failure ? failure.remoteError : undefined,
  );
  if (remote.success) return remote.data;
  return failure.code === "transport_failure" ||
    typeof failure.code !== "string"
    ? undefined
    : { code: failure.code, message: failure.message, retryable: false };
};

type Outcome =
  | { readonly error: ProtocolError; readonly kind: "failed" }
  | { readonly kind: "ended" }
  | { readonly kind: "reattach" };

/** Every frame, or with `--no-follow` the frames up to `synchronized`. */
const framesOf = (attachment: Attachment, stream: SessionAttachStream) =>
  attachment.follow
    ? stream
    : stream.pipe(Stream.takeUntil((frame) => frame.kind === "synchronized"));

/** How a finished stream ends the command, or that it must reattach. */
const outcomeOf = (
  attachment: Attachment,
  completed: boolean,
): Effect.Effect<Outcome> =>
  Ref.get(attachment.state).pipe(
    Effect.map(({ view }): Outcome => {
      if (view.end?.kind === "error")
        return {
          error: {
            code: view.end.code,
            message: view.end.message,
            retryable: false,
          },
          kind: "failed",
        };
      return completed && !attachment.follow
        ? { kind: "ended" }
        : { kind: "reattach" };
    }),
  );

/** One attachment until its stream ends: a resync or a lost transport reattaches. */
const attachOnce = (attachment: Attachment) =>
  Effect.gen(function* () {
    const { attachSession } = attachment.context.dependencies;
    if (attachSession === undefined)
      throw new CliArgumentError("Session attach is unavailable.");
    const after = sessionAttachCursor((yield* Ref.get(attachment.state)).view);
    const opened = yield* attachSession({
      ...(after === undefined ? {} : { after }),
      sessionId: attachment.sessionId,
    });
    if (!opened.ok)
      return { error: opened.error, kind: "failed" } satisfies Outcome;
    const ran = yield* Effect.result(
      Stream.runForEach(framesOf(attachment, opened.value), (frame) =>
        writeFrame(attachment, frame),
      ),
    );
    const refusal =
      ran._tag === "Failure" ? finalFailure(ran.failure) : undefined;
    if (refusal !== undefined)
      return { error: refusal, kind: "failed" } satisfies Outcome;
    return yield* outcomeOf(attachment, ran._tag === "Success");
  });

const finish = (attachment: Attachment, outcome: Outcome) =>
  Ref.get(attachment.state).pipe(
    Effect.map((state) => {
      if (!attachment.context.json)
        attachment.context.io.stdout(finishSessionAttachRender(state));
      return outcome.kind === "failed"
        ? reportError(outcome.error, attachment.context)
        : 0;
    }),
  );

/**
 * One attachment: the exit code when the follow ends, or nothing once the
 * backoff before the next attachment passed. `idle` counts the attachments
 * in a row that brought no new item.
 */
const followOnce = (
  attachment: Attachment,
  idle: Ref.Ref<number>,
): Effect.Effect<Option.Option<number>, CliArgumentError, CliServices> =>
  Effect.gen(function* () {
    const before = (yield* Ref.get(attachment.state)).view.sequence;
    const outcome = yield* attachOnce(attachment);
    if (outcome.kind !== "reattach")
      return Option.some(yield* finish(attachment, outcome));
    const progressed =
      (yield* Ref.get(attachment.state)).view.sequence > before;
    const nextIdle = yield* Ref.updateAndGet(idle, (count) =>
      progressed ? 0 : count + 1,
    );
    if (nextIdle > MAX_IDLE_REATTACHES)
      return Option.some(
        yield* finish(attachment, { error: NODE_UNAVAILABLE, kind: "failed" }),
      );
    yield* Effect.sleep(Duration.times(REATTACH_BACKOFF, nextIdle));
    return Option.none();
  });

const follow = (
  attachment: Attachment,
): Effect.Effect<number, CliArgumentError, CliServices> =>
  Ref.make(0).pipe(
    Effect.flatMap((idle) =>
      Effect.repeat(followOnce(attachment, idle), {
        until: (code): code is Option.Some<number> => Option.isSome(code),
      }),
    ),
    Effect.map((code) => code.value),
  );

/** The options that name a native session to claim, not a Maia Session to follow. */
const NATIVE_FORM = ["--runtime", "--external-id", ...TWO_PHASE_FLAGS];

const namesNativeSession = (tokens: readonly string[]): boolean =>
  tokens.some((token) =>
    NATIVE_FORM.some(
      (option) => token === option || token.startsWith(`${option}=`),
    ),
  );

/**
 * `maia session attach` has two forms. With a Session ID it follows that
 * Session's items; with `--runtime` and `--external-id` it claims a native
 * session in place, which the discovery commands own: the command tree hands
 * their runner in as `loadNative`, loaded when that form runs.
 */
export const sessionAttachRunner =
  (
    loadNative: () => Promise<
      (tokens: readonly string[], context: CommandContext) => CommandEffect
    >,
  ) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    namesNativeSession(tokens)
      ? Effect.promise(loadNative).pipe(
          Effect.flatMap((runNative) => runNative(tokens, context)),
        )
      : followSession(tokens, context);

/**
 * Attaches to one Session's item stream: the replay or snapshot, then live
 * items as they stream. `--no-follow` stops at the `synchronized` frame;
 * `--json` writes each frame as one NDJSON line.
 */
const followSession = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--after"]),
      new Set(["--no-follow"]),
    );
    requirePositionals(parsed.positionals, 1);
    const [sessionId = ""] = parsed.positionals;
    const after = readAttachCursor(parsed.options.get("--after"));
    const view =
      after === undefined
        ? initialSessionAttachView
        : { ...initialSessionAttachView, ...after };
    return yield* follow({
      context,
      follow: !parsed.flags.has("--no-follow"),
      sessionId,
      state: yield* Ref.make(initialAttachRenderState(view)),
    });
  });
