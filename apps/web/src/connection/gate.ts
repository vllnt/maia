import {
  classifyClientError,
  MaiaClientError,
  type MaiaTransport,
} from "@maiaos/sdk";
import {
  Cache,
  Clock,
  Data,
  Duration,
  Effect,
  Equal,
  Exit,
  Hash,
  Schedule,
  Semaphore,
} from "effect";

type Envelope = Parameters<MaiaTransport["request"]>[0];

/**
 * The most reads of one page that wait on the Node at once. The Node admits nine
 * ordinary operations from all its clients together and refuses the tenth
 * with `saturated` (HTTP 429), so a page keeps well under that and leaves
 * room for its own writes and for other tabs.
 */
export const READS_AT_ONCE = 4;

/** How long one answer serves every read of the same operation and input. */
export const ANSWER_LIFE = Duration.seconds(2);

/**
 * How long the Node's refusal of a read's precondition (`configuration_invalid`,
 * such as the diff of a Session with no worktree) serves the same read. The
 * same input meets the same refusal until something changes, and a write
 * clears it at once.
 */
export const REFUSAL_LIFE = Duration.seconds(60);

/** The wait before the first retry of a read the Node refused as busy; each next wait doubles. */
export const BUSY_FIRST_WAIT = Duration.millis(100);

/** The retries of a busy read before its answer goes to the caller: about 3 s in all, inside the read's 5.5 s deadline. */
export const BUSY_RETRIES = 5;

/** The Node's code for a request it turned away for lack of room. */
const BUSY_CODE = "saturated";

/**
 * The kind of saturation that frees within moments: the Node's request
 * slots. An account's limit and the host's headroom (disk, memory) do not,
 * so the page shows those to the person instead of asking again; the CLI and
 * the SDK's own transports follow the same rule.
 */
const ADMISSION = "admission";

/** The Node's code for a read whose precondition does not hold. */
const REFUSED_CODE = "configuration_invalid";

/** Stable JSON: object keys in order, so two callers that build the same input share it. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null)
    return `{${Object.keys(value)
      .toSorted()
      .map(
        (key) => `${JSON.stringify(key)}:${canonical(Reflect.get(value, key))}`,
      )
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
};

/**
 * One read as the cache knows it: the operation and its input. Two reads with
 * the same operation and input are the same read whatever their message ids;
 * the envelope of the first one is the one that goes to the Node.
 */
class ReadKey implements Equal.Equal {
  public constructor(
    public readonly id: string,
    public readonly envelope: Envelope,
  ) {}

  public [Equal.symbol](that: unknown): boolean {
    return that instanceof ReadKey && that.id === this.id;
  }

  public [Hash.symbol](): number {
    return Hash.string(this.id);
  }
}

const keyOf = (envelope: Envelope) =>
  new ReadKey(canonical(envelope.payload), envelope);

/** One field of an error answer's error, or none for a success or a body that is no envelope. */
const errorFieldOf = (answer: unknown, field: string): string | undefined => {
  if (typeof answer !== "object" || answer === null) return undefined;
  const payload: unknown = Reflect.get(answer, "payload");
  if (typeof payload !== "object" || payload === null) return undefined;
  if (Reflect.get(payload, "ok") !== false) return undefined;
  const error: unknown = Reflect.get(payload, "error");
  if (typeof error !== "object" || error === null) return undefined;
  const value: unknown = Reflect.get(error, field);
  return typeof value === "string" ? value : undefined;
};

/** The code of an error answer, or none for a success or a body that is no envelope. */
export const errorCodeOf = (answer: unknown): string | undefined =>
  errorFieldOf(answer, "code");

/** The Node turned the read away at its request slots, which free within moments. */
const isAdmissionBusy = (answer: unknown): boolean =>
  errorCodeOf(answer) === BUSY_CODE &&
  errorFieldOf(answer, "saturation") === ADMISSION;

/**
 * The transport refused the read before the Node ran it, at a limit that
 * frees within moments (D-398): the Node's connection limit over HTTP, which
 * the SDK raises as the Node's `saturated` with `admission`, or a shell
 * limit, which it raises as its own `saturated` with no remote error. A
 * native confirmation already open (`confirmation_unavailable`), a machine
 * or an account with no room, and a `saturated` of no kind are not.
 */
const isHeldBack = (cause: unknown): boolean => {
  const { code, saturation } = classifyClientError(cause, { mutation: false });
  if (code !== BUSY_CODE) return false;
  return (
    saturation === ADMISSION ||
    (cause instanceof MaiaClientError && cause.remoteError === undefined)
  );
};

/** The Node turned the read away at its limit: it never ran, so it may go again. */
class Busy extends Data.TaggedError("Busy")<{ readonly answer: unknown }> {}

/** The transport held the read back at a limit (`isHeldBack`): it never ran, so it may go again. */
class HeldBack extends Data.TaggedError("HeldBack")<{
  readonly cause: unknown;
}> {}

/** A transport failure, kept as the error the SDK sees. */
class Failed extends Data.TaggedError("Failed")<{ readonly cause: unknown }> {}

const receiveAnswer = (
  { messageId }: Envelope,
  answer: unknown,
): Effect.Effect<unknown, Busy | Failed> => {
  if (
    typeof answer === "object" &&
    answer !== null &&
    "correlationId" in answer &&
    answer.correlationId !== messageId
  )
    return Effect.fail(
      new Failed({
        cause: new MaiaClientError(
          "correlation_mismatch",
          "The Maia response did not match the request message.",
        ),
      }),
    );
  return isAdmissionBusy(answer)
    ? Effect.fail(new Busy({ answer }))
    : Effect.succeed(answer);
};

/**
 * The shared answer, addressed to this caller's own request. The Node names
 * the request it answers (`correlationId`); one answer serves every caller
 * of the read, so each gets it under its own message id. A busy refusal
 * carries no correlation (the Node answers it before it reads the request),
 * yet answers this request, so it gets one too. A frame refusal without an
 * ID keeps that shape so the SDK can distinguish it from a correlated reply.
 */
const addressed = (answer: unknown, envelope: Envelope): unknown =>
  typeof answer === "object" &&
  answer !== null &&
  ("correlationId" in answer || errorCodeOf(answer) !== "frame_invalid")
    ? { ...answer, correlationId: envelope.messageId }
    : answer;

/** How long an answer serves the next read with the same key; a failure serves none. */
const lifeOf = (exit: Exit.Exit<unknown, unknown>): Duration.Duration => {
  if (Exit.isFailure(exit)) return Duration.zero;
  const code = errorCodeOf(exit.value);
  if (code === undefined) return ANSWER_LIFE;
  return code === REFUSED_CODE ? REFUSAL_LIFE : Duration.zero;
};

/** How a busy read waits and goes again; a test shortens the waits. */
export type BusyPolicy = {
  readonly firstWait: Duration.Input;
  readonly retries: number;
};

const BUSY_POLICY: BusyPolicy = {
  firstWait: BUSY_FIRST_WAIT,
  retries: BUSY_RETRIES,
};

/** The page's reads in front of its transport, and the call a write makes once it changed something. */
export type ReadGate = {
  /** Forgets every held answer: the next read of anything asks the Node again. */
  readonly forget: Effect.Effect<void>;
  /** Forgets the held answers of one operation, for a caller that knows they are older than what it read since. */
  readonly forgetOf: (method: string) => Effect.Effect<void>;
  readonly transport: MaiaTransport;
};

/** One read sent through the page's permits, again while the Node is busy; the last busy answer goes to the caller. */
const sending = (inner: MaiaTransport, busy: BusyPolicy) => {
  const permits = Semaphore.makeUnsafe(READS_AT_ONCE);
  const retryBusy = Schedule.exponential(busy.firstWait).pipe(
    Schedule.jittered,
  );
  return (envelope: Envelope) =>
    Effect.tryPromise({
      catch: (cause) =>
        isHeldBack(cause) ? new HeldBack({ cause }) : new Failed({ cause }),
      try: (signal) => inner.request(envelope, { signal }),
    }).pipe(
      Semaphore.withPermit(permits),
      Effect.flatMap((answer) => receiveAnswer(envelope, answer)),
      Effect.retry({
        schedule: retryBusy,
        times: busy.retries,
        while: (error) => error._tag === "Busy" || error._tag === "HeldBack",
      }),
      Effect.catchTag("Busy", ({ answer }) => Effect.succeed(answer)),
      Effect.catchTag("HeldBack", ({ cause }) =>
        Effect.fail(new Failed({ cause })),
      ),
    );
};

/** The operation an envelope names: `payload.method`. */
const methodOf = ({ envelope }: ReadKey): unknown =>
  typeof envelope.payload === "object" && envelope.payload !== null
    ? Reflect.get(envelope.payload, "method")
    : undefined;

/** Forgets the held answers of one operation. */
const forgetOf =
  (answers: Cache.Cache<ReadKey, unknown, Failed>) => (method: string) =>
    Effect.flatMap(Cache.keys(answers), (keys) =>
      Effect.forEach(
        [...keys].filter((key) => methodOf(key) === method),
        (key) => Cache.invalidate(answers, key),
        { discard: true },
      ),
    );

/** Runs a program on the gate's clock: the platform's, or a test's. */
const onClock =
  (clock: Clock.Clock | undefined) =>
  <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
    clock === undefined
      ? effect
      : effect.pipe(Effect.provideService(Clock.Clock, clock));

/** The held or new answer to one read, addressed to its caller; a transport failure fails with the transport's own error. */
const answerOf = (
  answers: Cache.Cache<ReadKey, unknown, Failed>,
  envelope: Envelope,
) =>
  Cache.get(answers, keyOf(envelope)).pipe(
    Effect.map((answer) => addressed(answer, envelope)),
    Effect.catchTag("Failed", ({ cause }) => Effect.fail(cause)),
  );

/**
 * One page's reads, in front of the transport. Reads of the same operation
 * and input share one request while it runs and its answer for
 * `ANSWER_LIFE` after; at most `READS_AT_ONCE` go to the Node at once; a
 * read the Node turns away as busy waits and goes again, `BUSY_RETRIES`
 * times, the wait doubling from `BUSY_FIRST_WAIT`. A caller that gives up
 * (its signal aborts) leaves the shared request to the others; the request
 * stops when the last one leaves. Writes never pass here: they go to the
 * Node once, as they are.
 */
export const makeReadGate = (
  inner: MaiaTransport,
  busy: BusyPolicy = BUSY_POLICY,
  /** The clock of the answers' lives and the busy waits; a test passes its test clock. */
  clock?: Clock.Clock,
): ReadGate => {
  const send = sending(inner, busy);
  const answers = Effect.runSync(
    Cache.makeWith((key: ReadKey) => send(key.envelope), {
      capacity: 512,
      timeToLive: lifeOf,
    }),
  );
  const timed = onClock(clock);
  return {
    forget: Cache.invalidateAll(answers),
    forgetOf: forgetOf(answers),
    transport: {
      request: (envelope, options) =>
        Effect.runPromise(
          timed(answerOf(answers, envelope)),
          options?.signal === undefined
            ? undefined
            : { signal: options.signal },
        ),
    },
  };
};
