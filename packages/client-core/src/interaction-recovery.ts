import {
  type Interaction,
  type InteractionAnswer,
  type InteractionRespondParameters,
  interactionRespondParametersSchema,
} from "@maiaos/sdk";
import { Effect, Option, Ref, Semaphore } from "effect";

import {
  InteractionError,
  type InteractionService,
  type InteractionTarget,
} from "./interaction.js";

type Intent = {
  readonly input: InteractionRespondParameters;
  readonly target: InteractionTarget;
};
type Recovery = {
  readonly api: InteractionService;
  readonly gate: Semaphore.Semaphore;
  readonly intents: Ref.Ref<ReadonlyMap<string, Intent>>;
};
const key = (target: InteractionTarget, id: string) =>
  JSON.stringify([target.projectId, target.sessionId, id]);
export type InteractionRecoveryEntry = {
  readonly commandId: string;
  readonly interactionId: string;
};
const validAnswer = (record: Interaction, answer: InteractionAnswer) =>
  record.kind === "question"
    ? answer.kind === "text"
    : answer.kind === "selection" &&
      answer.optionIds.every((id) =>
        record.options.some((option) => option.optionId === id),
      );
const parameters = (
  record: Interaction,
  answer: InteractionAnswer,
  commandId: string,
) =>
  Effect.try({
    catch: () => new InteractionError("invalid"),
    try: () =>
      interactionRespondParametersSchema.parse({
        answer:
          answer.kind === "text"
            ? { ...answer }
            : { kind: "selection", optionIds: [...answer.optionIds] },
        commandId,
        expectedRevision: record.revision,
        interactionId: record.interactionId,
      }),
  });
const prepare = (
  { api, intents }: Recovery,
  target: InteractionTarget,
  {
    answer,
    record,
  }: { readonly answer: InteractionAnswer; readonly record: Interaction },
) =>
  Effect.gen(function* () {
    if (
      record.projectId !== target.projectId ||
      record.sessionId !== target.sessionId ||
      record.lifecycleStatus !== "pending"
    )
      return yield* Effect.fail(new InteractionError("stale"));
    const current = yield* Ref.get(intents);
    if (current.has(key(target, record.interactionId)))
      return yield* Effect.fail(new InteractionError("outcome_unknown"));
    if (current.size >= 8)
      return yield* Effect.fail(new InteractionError("saturated"));
    if (!validAnswer(record, answer))
      return yield* Effect.fail(new InteractionError("invalid"));
    const input = yield* parameters(record, answer, yield* api.newCommandId);
    const intent = { input, target: { ...target } };
    yield* Ref.update(intents, (items) =>
      new Map(items).set(key(target, record.interactionId), intent),
    );
    return intent;
  });
const exclusive = <TValue>(
  { gate }: Recovery,
  effect: Effect.Effect<TValue, InteractionError>,
) =>
  gate
    .withPermitsIfAvailable(1)(effect)
    .pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new InteractionError("saturated")),
          onSome: Effect.succeed,
        }),
      ),
    );
const forget = ({ intents }: Recovery, intent: Intent) =>
  Ref.update(intents, (items) => {
    const copy = new Map(items);
    copy.delete(key(intent.target, intent.input.interactionId));
    return copy;
  });
const send = (state: Recovery, intent: Intent, retrying: boolean) =>
  state.api.respond(intent.target, intent.input).pipe(
    Effect.tap(() => forget(state, intent)),
    // A retry's failure cannot resolve an earlier unverified attempt.
    Effect.tapError((error) =>
      !retrying && error.reason !== "outcome_unknown"
        ? forget(state, intent)
        : Effect.void,
    ),
  );
const entries = ({ intents }: Recovery, target: InteractionTarget) =>
  Ref.get(intents).pipe(
    Effect.map((items) =>
      [...items.values()]
        .filter(
          (item) =>
            item.target.projectId === target.projectId &&
            item.target.sessionId === target.sessionId,
        )
        .map(({ input }) => ({
          commandId: input.commandId,
          interactionId: input.interactionId,
        })),
    ),
  );
const retry = (state: Recovery, target: InteractionTarget, id: string) =>
  exclusive(
    state,
    Ref.get(state.intents).pipe(
      Effect.flatMap((items) => {
        const intent = items.get(key(target, id));
        return intent === undefined
          ? Effect.fail(new InteractionError("stale"))
          : send(state, intent, true);
      }),
    ),
  );
/** Private, bounded, in-memory retry material. Never evict an uncertain intent. */
export const makeInteractionRecovery = (api: InteractionService) =>
  Effect.gen(function* () {
    const intents = yield* Ref.make<ReadonlyMap<string, Intent>>(new Map());
    const gate = yield* Semaphore.make(1);
    const state = { api, gate, intents };
    return {
      entries: (target: InteractionTarget) => entries(state, target),
      retry: (target: InteractionTarget, id: string) =>
        retry(state, target, id),
      submit: (
        target: InteractionTarget,
        record: Interaction,
        answer: InteractionAnswer,
      ) =>
        exclusive(
          state,
          prepare(state, target, { answer, record }).pipe(
            Effect.flatMap((intent) => send(state, intent, false)),
          ),
        ),
    };
  });
export type InteractionRecovery = Effect.Success<
  ReturnType<typeof makeInteractionRecovery>
>;
