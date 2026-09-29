import type {
  Experimental_RealtimeClientEvent as RealtimeClientEvent,
  Experimental_RealtimeSessionOptions as RealtimeSessionOptions,
  Experimental_RealtimeState as RealtimeState,
} from "ai";
import { Experimental_AbstractRealtimeSession as AbstractRealtimeSession } from "ai";
import {
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";

import {
  classifyRealtimeError,
  type RealtimePublicDiagnostic,
} from "./realtime-public-diagnostic.ts";
import { makeVoiceHealth, type VoiceHealthRecorder } from "./voice-health.ts";

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${canonical(Reflect.get(value, key))}`,
      )
      .join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
};

/** The normalized SDK acknowledgement exposes provider configuration in raw. */
export const acknowledgesNodeContext = (
  raw: unknown,
  config: Extract<RealtimeClientEvent, { type: "session-update" }>["config"],
): boolean => {
  if (raw === null || typeof raw !== "object") return false;
  const session: unknown = Reflect.get(raw, "session");
  if (session === null || typeof session !== "object") return false;
  return (
    typeof config.instructions === "string" &&
    config.instructions.length > 0 &&
    Reflect.get(session, "instructions") === config.instructions &&
    Array.isArray(config.tools) &&
    config.tools.length > 0 &&
    canonical(Reflect.get(session, "tools")) === canonical(config.tools)
  );
};

const initialState: RealtimeState = {
  events: [],
  isCapturing: false,
  isPlaying: false,
  messages: [],
  status: "disconnected",
};

type ToolCall = Parameters<
  NonNullable<RealtimeSessionOptions["onToolCall"]>
>[0]["toolCall"];

export type RealtimeSdkSessionOptions = Omit<
  RealtimeSessionOptions,
  "onError" | "onEvent" | "onToolCall"
> & {
  readonly onError: () => void;
  readonly onToolCall: (toolCall: ToolCall) => Effect.Effect<unknown, unknown>;
};

/** One SDK reducer, transport, audio owner, and callback scope per activation. */
export class RealtimeSdkSession extends AbstractRealtimeSession {
  readonly #projection: SubscriptionRef.SubscriptionRef<RealtimeState>;
  readonly #subscriptionScope: Scope.Scope;
  readonly #toolScope: Scope.Closeable;
  readonly #health: VoiceHealthRecorder;
  #active = true;
  #contextUpdates = 0;
  #contextAcknowledgements = -1; // The SDK sends its own initial configuration.
  #greetingConsumed = false;
  #contextConfig:
    | Extract<RealtimeClientEvent, { type: "session-update" }>["config"]
    | undefined;
  #diagnostic: RealtimePublicDiagnostic | undefined;

  #toolCleanup: Fiber.Fiber<void> | undefined;

  constructor(
    options: RealtimeSdkSessionOptions,
    resources: {
      readonly health: VoiceHealthRecorder;
      readonly projection: SubscriptionRef.SubscriptionRef<RealtimeState>;
      readonly subscriptionScope: Scope.Scope;
      readonly toolScope: Scope.Closeable;
    },
  ) {
    super({
      ...options,
      onError: (error) => {
        this.#reportError(error, options.onError);
      },
      onEvent: (event) => {
        this.#recordEvent(event);
      },
      onToolCall: ({ toolCall }) =>
        this.#runTool(() => options.onToolCall(toolCall)),
    });
    this.#health = resources.health;
    this.#projection = resources.projection;
    this.#subscriptionScope = resources.subscriptionScope;
    this.#toolScope = resources.toolScope;
  }

  #recordEvent(
    event: Parameters<NonNullable<RealtimeSessionOptions["onEvent"]>>[0],
  ): void {
    Effect.runSync(
      Effect.sync(() => {
        if (!this.#active) return;
        if (event.type === "audio-delta")
          this.#health.record({ type: "audio" });
        if (
          event.type === "input-transcription-completed" ||
          event.type === "audio-transcript-delta" ||
          event.type === "audio-transcript-done"
        )
          this.#health.record({ type: "transcription" });
        if (event.type === "session-updated")
          this.#acknowledgeContext(event.raw);
        if (event.type === "error") {
          this.#health.record({ type: "failure" });
          this.#diagnostic = classifyRealtimeError(event);
        }
      }),
    );
  }

  #acknowledgeContext(raw: unknown): void {
    this.#contextAcknowledgements += 1;
    const config = this.#contextConfig;
    if (config === undefined || !acknowledgesNodeContext(raw, config)) return;
    this.#health.record({ type: "acknowledged" });
    if (
      !this.#greetingConsumed &&
      this.#contextAcknowledgements === this.#contextUpdates
    ) {
      this.#greetingConsumed = true;
      this.requestResponse({ modalities: ["audio"] });
    }
  }

  #reportError(error: Error, onError: () => void): void {
    Effect.runSync(
      Effect.sync(() => {
        if (!this.#active) return;
        this.#health.record({ type: "failure" });
        this.#diagnostic ??= classifyRealtimeError(error);
        onError();
      }),
    );
  }

  getHealthSnapshot = () => this.#health.snapshot();

  getErrorDiagnostic = (): RealtimePublicDiagnostic | undefined =>
    this.#diagnostic;

  getSnapshot = (): RealtimeState =>
    SubscriptionRef.getUnsafe(this.#projection);

  subscribe = (onChange: () => void): (() => void) => {
    const fiber = Effect.runSync(
      Effect.forkIn(
        SubscriptionRef.changes(this.#projection).pipe(
          Stream.runForEach(() => Effect.sync(onChange)),
        ),
        this.#subscriptionScope,
      ),
    );
    return () => {
      Effect.runFork(Fiber.interrupt(fiber));
    };
  };

  /** Revokes callbacks and tools synchronously; disposal remains scope-owned. */
  revoke(): void {
    if (!this.#active) return;
    this.#active = false;
    this.#health.revoke();
    this.stopAudioCapture();
    this.stopPlayback();
    this.#closeToolScope();
  }

  sendSessionUpdate(config: RealtimeClientEvent): void {
    if (!this.#active) return;
    if (config.type === "session-update") {
      this.#contextUpdates += 1;
      this.#contextConfig = config.config;
      // Muting consumes the opportunity, including before the first acknowledgement.
      if (!config.config.outputModalities?.includes("audio"))
        this.#greetingConsumed = true;
    }
    this.sendEvent(config);
  }

  protected setState<TKey extends keyof RealtimeState>(
    _key: TKey,
    _value: RealtimeState[TKey],
  ): void {
    if (this.#active) {
      this.#health.record({
        capture: this.state.isCapturing,
        playback: this.state.isPlaying,
        status: this.state.status,
        type: "state",
      });
      Effect.runSync(SubscriptionRef.set(this.#projection, this.state));
    }
  }

  #closeToolScope(): void {
    if (this.#toolCleanup !== undefined) return;
    this.#toolCleanup = Effect.runFork(Scope.close(this.#toolScope, Exit.void));
  }

  /** Waits for every revoked tool call and its finalizers to settle. */
  awaitToolCleanup(): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.#closeToolScope();
      const cleanup = this.#toolCleanup;
      return cleanup === undefined ? Effect.void : Fiber.join(cleanup);
    });
  }

  #runTool(
    makeProgram: () => Effect.Effect<unknown, unknown>,
  ): Promise<unknown> {
    const guarded = Effect.suspend(() => {
      if (!this.#active) return Effect.interrupt;
      return makeProgram().pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            this.#health.record({ type: "tool-returned" });
          }),
        ),
        Effect.tapError(() =>
          Effect.sync(() => {
            this.#health.record({ type: "tool-failed" });
          }),
        ),
        Effect.flatMap((result) =>
          this.#active ? Effect.succeed(result) : Effect.interrupt,
        ),
      );
    });
    const fiber = Effect.runSync(Effect.forkIn(guarded, this.#toolScope));
    return Effect.runPromise(Fiber.join(fiber));
  }
}

export const makeRealtimeSdkSession = (
  options: RealtimeSdkSessionOptions,
): Effect.Effect<RealtimeSdkSession, never, Scope.Scope> =>
  Effect.gen(function* () {
    const subscriptionScope = yield* Effect.scope;
    const toolScope = yield* Scope.make();
    const projection = yield* SubscriptionRef.make(initialState);
    const health = yield* makeVoiceHealth();
    const session = new RealtimeSdkSession(options, {
      health,
      projection,
      subscriptionScope,
      toolScope,
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        session.revoke();
      }).pipe(
        Effect.andThen(session.awaitToolCleanup()),
        Effect.ensuring(
          Effect.sync(() => {
            session.dispose();
          }),
        ),
      ),
    );
    return session;
  });

export class RealtimeSdkSessionFactory extends Context.Service<
  RealtimeSdkSessionFactory,
  {
    readonly make: typeof makeRealtimeSdkSession;
  }
>()("@maiaos/client/RealtimeSdkSessionFactory") {
  static readonly layer = Layer.succeed(this, {
    make: makeRealtimeSdkSession,
  });
}
