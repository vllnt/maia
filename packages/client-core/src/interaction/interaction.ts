import {
  type InteractionListResult,
  type InteractionRespondParameters,
  type InteractionRespondResult,
  type InteractionShowResult,
  type LocalNodeClient,
  MaiaClientError,
} from "@maiaos/sdk";
import { Context, Data, Effect, Layer } from "effect";

export type {
  Interaction,
  InteractionAnswer,
  InteractionDetail,
} from "@maiaos/sdk";

export type InteractionTarget = {
  readonly projectId: string;
  readonly sessionId: string;
};
export type InteractionErrorReason =
  | "denied"
  | "expired"
  | "invalid"
  | "offline"
  | "outcome_unknown"
  | "saturated"
  | "stale"
  | "unavailable";
export class InteractionError extends Data.TaggedError("InteractionError")<{
  readonly message: string;
  readonly reason: InteractionErrorReason;
}> {
  constructor(reason: InteractionErrorReason) {
    super({ message: `Interaction ${reason.replaceAll("_", " ")}.`, reason });
  }
}
export type InteractionService = {
  readonly list: (
    target: InteractionTarget,
    afterCursor?: string,
  ) => Effect.Effect<InteractionListResult, InteractionError>;
  readonly newCommandId: Effect.Effect<string, InteractionError>;
  readonly respond: (
    target: InteractionTarget,
    input: InteractionRespondParameters,
  ) => Effect.Effect<InteractionRespondResult, InteractionError>;
  readonly show: (
    target: InteractionTarget,
    interactionId: string,
  ) => Effect.Effect<InteractionShowResult, InteractionError>;
};
export class InteractionApi extends Context.Service<
  InteractionApi,
  InteractionService
>()("@maiaos/client-core/InteractionApi") {}
export type InteractionClient = Pick<
  LocalNodeClient,
  "listInteractions" | "respondToInteraction" | "showInteraction"
>;
export const INTERACTION_PAGE_SIZE = 8;
const nativeDenial = (error: MaiaClientError): boolean => {
  const cause = error.cause;
  const reason =
    typeof cause === "object" && cause !== null
      ? Reflect.get(cause, "reason")
      : undefined;
  return (
    error.code === "invalid_request" &&
    (reason === "request_denied" || reason === "credential_invalid")
  );
};
const mapError = (error: unknown, mutation: boolean): InteractionError => {
  if (error instanceof InteractionError) return error;
  if (error instanceof MaiaClientError) {
    const code = error.remoteError?.code ?? error.code;
    if (code === "interaction_expired") return new InteractionError("expired");
    if (code === "storage_conflict") return new InteractionError("stale");
    if (
      code === "authentication_failed" ||
      code === "authorization_failed" ||
      code === "resource_not_found"
    )
      return new InteractionError("denied");
    if (code === "saturated") return new InteractionError("saturated");
    if (nativeDenial(error)) return new InteractionError("denied");
    if (code === "invalid_request" || code === "frame_invalid")
      return new InteractionError("invalid");
    if (code === "command_not_implemented")
      return new InteractionError("unavailable");
    if (mutation) return new InteractionError("outcome_unknown");
    if (code === "invalid_response" || code === "correlation_mismatch")
      return new InteractionError("invalid");
  }
  return new InteractionError(mutation ? "outcome_unknown" : "offline");
};
const call = <TResult>(
  request: (signal: AbortSignal) => Promise<TResult>,
  mutation = false,
) =>
  Effect.tryPromise({
    catch: (error) => mapError(error, mutation),
    try: request,
  }).pipe(
    Effect.timeoutOrElse({
      duration: "5500 millis",
      orElse: () =>
        Effect.fail(
          new InteractionError(mutation ? "outcome_unknown" : "offline"),
        ),
    }),
  );
const matches = (actual: InteractionTarget, expected: InteractionTarget) =>
  actual.projectId === expected.projectId &&
  actual.sessionId === expected.sessionId;
const scopeError = (mutation = false) =>
  Effect.fail(new InteractionError(mutation ? "outcome_unknown" : "stale"));
type Dependencies = {
  readonly client: InteractionClient;
  readonly identifier: Effect.Effect<string, InteractionError>;
};
const list =
  ({ client, identifier }: Dependencies): InteractionService["list"] =>
  (target, afterCursor) =>
    Effect.gen(function* () {
      const messageId = yield* identifier;
      const result = yield* call((signal) =>
        client.listInteractions(
          {
            ...target,
            limit: INTERACTION_PAGE_SIZE,
            ...(afterCursor === undefined ? {} : { afterCursor }),
          },
          { messageId, signal },
        ),
      );
      if (
        !matches(result, target) ||
        result.items.length > INTERACTION_PAGE_SIZE ||
        result.items.some((item) => !matches(item, target))
      )
        return yield* scopeError();
      return result;
    });
const show =
  ({ client, identifier }: Dependencies): InteractionService["show"] =>
  (target, interactionId) =>
    Effect.gen(function* () {
      const messageId = yield* identifier;
      const result = yield* call((signal) =>
        client.showInteraction({ interactionId }, { messageId, signal }),
      );
      if (
        !matches(result.interaction, target) ||
        result.interaction.interactionId !== interactionId
      )
        return yield* scopeError();
      return result;
    });
export const makeInteractionLayer = (dependencies: Dependencies) =>
  Layer.succeed(InteractionApi, {
    list: list(dependencies),
    newCommandId: dependencies.identifier,
    respond: (target, input) =>
      Effect.gen(function* () {
        // Verify immutable scope before dispatch, not after recording an answer.
        yield* show(dependencies)(target, input.interactionId);
        const messageId = yield* dependencies.identifier;
        const result = yield* call(
          (signal) =>
            dependencies.client.respondToInteraction(input, {
              messageId,
              signal,
            }),
          true,
        );
        if (
          !matches(result.interaction, target) ||
          result.interaction.interactionId !== input.interactionId ||
          result.commandId !== input.commandId
        )
          return yield* scopeError(true);
        return result;
      }),
    show: show(dependencies),
  });
export const unavailableInteractionLayer = Layer.succeed(InteractionApi, {
  list: () => Effect.fail(new InteractionError("unavailable")),
  newCommandId: Effect.fail(new InteractionError("unavailable")),
  respond: () => Effect.fail(new InteractionError("unavailable")),
  show: () => Effect.fail(new InteractionError("unavailable")),
});
