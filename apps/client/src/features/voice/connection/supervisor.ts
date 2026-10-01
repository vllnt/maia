import {
  Data,
  Effect,
  Fiber,
  Option,
  Ref,
  type Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";

export type RealtimeOwnedSession = {
  readonly connect: () => Promise<void>;
  readonly disconnect: () => void;
  readonly revoke: () => void;
};

export type RealtimeActivationCallbacks = {
  readonly onSdkError: () => void;
};

export type RealtimeActivation<TSession extends RealtimeOwnedSession> = {
  readonly makeSession: (
    callbacks: RealtimeActivationCallbacks,
  ) => Effect.Effect<TSession, never, Scope.Scope>;
  readonly onError: () => void;
  readonly onTerminalError: () => void;
};

type Activation<TSession extends RealtimeOwnedSession> = {
  readonly controller: AbortController;
  readonly options: RealtimeActivation<TSession>;
  readonly pending: Ref.Ref<boolean>;
  revoked: boolean;
  session?: TSession;
};

class RealtimeConnectionError extends Data.TaggedError(
  "RealtimeConnectionError",
) {}

const clearCurrent = <TSession extends RealtimeOwnedSession>(
  current: SubscriptionRef.SubscriptionRef<Option.Option<TSession>>,
  session: TSession,
): Effect.Effect<void> =>
  SubscriptionRef.update(current, (value) =>
    Option.isSome(value) && value.value === session ? Option.none() : value,
  );

const notifyActivation = <TSession extends RealtimeOwnedSession>(
  activation: Activation<TSession>,
  permitOwner: Ref.Ref<Option.Option<Activation<TSession>>>,
  notification: "connection-rejection" | "sdk-error",
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const owner = yield* Ref.get(permitOwner);
    if (
      activation.revoked ||
      Option.isNone(owner) ||
      owner.value !== activation
    )
      return;
    yield* Effect.sync(activation.options.onError);
    if (notification === "sdk-error")
      yield* Effect.sync(activation.options.onTerminalError);
  });

const connectSession = <TSession extends RealtimeOwnedSession>(
  activation: Activation<TSession>,
  session: TSession,
) =>
  Ref.set(activation.pending, true).pipe(
    Effect.andThen(
      Effect.tryPromise({
        catch: () => new RealtimeConnectionError(),
        try: () => session.connect(),
      }),
    ),
    Effect.ensuring(Ref.set(activation.pending, false)),
    // No SDK cancellation signal: keep ownership through setup settlement.
    Effect.uninterruptible,
    Effect.as(true),
    Effect.catchTag("RealtimeConnectionError", () => Effect.succeed(false)),
  );

const ownSession = <TSession extends RealtimeOwnedSession>(
  activation: Activation<TSession>,
  permitOwner: Ref.Ref<Option.Option<Activation<TSession>>>,
  current: SubscriptionRef.SubscriptionRef<Option.Option<TSession>>,
) =>
  Effect.gen(function* () {
    const session = yield* activation.options.makeSession({
      onSdkError: () => {
        Effect.runSync(notifyActivation(activation, permitOwner, "sdk-error"));
      },
    });
    activation.session = session;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        session.revoke();
      }).pipe(Effect.andThen(clearCurrent(current, session))),
    );
    return session;
  });

const ownPermit = <TSession extends RealtimeOwnedSession>(
  activation: Activation<TSession>,
  permitOwner: Ref.Ref<Option.Option<Activation<TSession>>>,
  current: SubscriptionRef.SubscriptionRef<Option.Option<TSession>>,
) =>
  Effect.gen(function* () {
    yield* Ref.set(permitOwner, Option.some(activation));
    yield* Effect.addFinalizer(() =>
      Ref.update(permitOwner, (owner) =>
        Option.isSome(owner) && owner.value === activation
          ? Option.none()
          : owner,
      ),
    );

    const session = yield* ownSession(activation, permitOwner, current);

    if (activation.revoked) return;
    yield* SubscriptionRef.set(current, Option.some(session));

    const connected = yield* connectSession(activation, session);

    if (!connected) {
      yield* notifyActivation(activation, permitOwner, "connection-rejection");
      return;
    }
    yield* Effect.never;
  });

const subscribeCurrent =
  <TSession>(
    current: SubscriptionRef.SubscriptionRef<Option.Option<TSession>>,
  ) =>
  (onChange: () => void): (() => void) => {
    const fiber = Effect.runFork(
      SubscriptionRef.changes(current).pipe(
        Stream.runForEach(() => Effect.sync(onChange)),
      ),
    );
    return () => {
      Effect.runFork(Fiber.interrupt(fiber));
    };
  };

const revokeActivation = <TSession extends RealtimeOwnedSession>(
  activation: Activation<TSession>,
  current: SubscriptionRef.SubscriptionRef<Option.Option<TSession>>,
): void => {
  if (activation.revoked) return;
  activation.revoked = true;
  const session = activation.session;
  if (session !== undefined) {
    session.revoke();
    Effect.runSync(clearCurrent(current, session));
    // Stop a created socket, but await setup settlement before disposal.
    if (Effect.runSync(Ref.get(activation.pending))) session.disconnect();
  }
  activation.controller.abort();
};

const readCurrent = <TSession>(
  current: SubscriptionRef.SubscriptionRef<Option.Option<TSession>>,
): TSession | undefined => {
  const value = SubscriptionRef.getUnsafe(current);
  return Option.isSome(value) ? value.value : undefined;
};

export const makeRealtimeConnectionSupervisor = <
  TSession extends RealtimeOwnedSession,
>() => {
  const semaphore = Semaphore.makeUnsafe(1);
  const permitOwner = Ref.makeUnsafe(Option.none<Activation<TSession>>());
  const current = Effect.runSync(SubscriptionRef.make(Option.none<TSession>()));

  return {
    activate: (options: RealtimeActivation<TSession>): (() => void) => {
      const activation: Activation<TSession> = {
        controller: new AbortController(),
        options,
        pending: Ref.makeUnsafe(false),
        revoked: false,
      };
      const activationEffect = semaphore.withPermit(
        Effect.scoped(ownPermit(activation, permitOwner, current)),
      );
      Effect.runFork(activationEffect, {
        signal: activation.controller.signal,
      });

      return () => {
        revokeActivation(activation, current);
      };
    },
    getCurrent: () => readCurrent(current),
    subscribe: subscribeCurrent(current),
  };
};
