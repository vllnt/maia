import type {
  InteractionAnswer,
  InteractionDetail,
  InteractionListResult,
} from "@maiaos/sdk";
import { Effect, FiberSet, Ref, Semaphore } from "effect";

import {
  InteractionApi,
  InteractionError,
  type InteractionErrorReason,
  type InteractionService,
  type InteractionTarget,
} from "./interaction.js";
import {
  type InteractionRecovery,
  type InteractionRecoveryEntry,
  makeInteractionRecovery,
} from "./interaction-recovery.js";

export type InteractionViewState = {
  readonly busy: boolean;
  readonly detail?: InteractionDetail;
  readonly error?: InteractionErrorReason;
  readonly page?: InteractionListResult;
  readonly recovery: readonly InteractionRecoveryEntry[];
};
type View = {
  readonly api: InteractionService;
  readonly closed: Ref.Ref<boolean>;
  readonly emit: (state: InteractionViewState) => void;
  readonly recovery: InteractionRecovery;
  readonly state: Ref.Ref<InteractionViewState>;
  readonly target: InteractionTarget;
};
const publish = (view: View, state: InteractionViewState) =>
  Effect.gen(function* () {
    if (yield* Ref.get(view.closed)) return;
    const next = {
      ...state,
      recovery: yield* view.recovery.entries(view.target),
    };
    yield* Ref.set(view.state, next);
    yield* Effect.sync(() => {
      view.emit(next);
    });
  });
const update = (
  view: View,
  change: (state: InteractionViewState) => InteractionViewState,
) =>
  Ref.get(view.state).pipe(
    Effect.flatMap((state) => publish(view, change(state))),
  );
const action = (
  view: View,
  gate: Semaphore.Semaphore,
  effect: Effect.Effect<InteractionViewState, InteractionError>,
) =>
  gate
    .withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        if (yield* Ref.get(view.closed)) return;
        yield* update(view, (state) => ({ ...state, busy: true }));
        // One admitted action at a time; no event backlog and at most four starts/s.
        yield* Effect.sleep("250 millis");
        yield* effect.pipe(
          Effect.matchEffect({
            onFailure: (error) =>
              update(view, (state) => ({
                ...state,
                busy: false,
                error: error.reason,
              })),
            onSuccess: ({ error: _error, ...state }) =>
              publish(view, { ...state, busy: false }),
          }),
        );
      }),
    )
    .pipe(Effect.asVoid);
const readPage = (view: View, afterCursor?: string) =>
  view.api
    .list(view.target, afterCursor)
    .pipe(Effect.map((page) => ({ busy: false, page, recovery: [] })));
const withDetail = (
  state: InteractionViewState,
  detail: InteractionDetail,
): InteractionViewState => {
  const {
    answer: _answer,
    respondingActorId: _actor,
    responseDigest: _digest,
    ...projection
  } = detail;
  const page = state.page;
  if (page === undefined) return { ...state, detail };
  const { nextCursor: _cursor, ...snapshot } = page;
  return {
    ...state,
    detail,
    page: {
      ...snapshot,
      items: page.items.map((item) =>
        item.interactionId === detail.interactionId ? projection : item,
      ),
    },
  };
};
const show = (view: View, id: string) =>
  Effect.gen(function* () {
    const result = yield* view.api.show(view.target, id);
    return withDetail(yield* Ref.get(view.state), result.interaction);
  });
const submit = (view: View, id: string, answer: InteractionAnswer) =>
  Effect.gen(function* () {
    const state = yield* Ref.get(view.state);
    if (state.error !== undefined || state.page === undefined)
      return yield* Effect.fail(new InteractionError("stale"));
    const record =
      state.detail?.interactionId === id
        ? state.detail
        : state.page.items.find((item) => item.interactionId === id);
    if (record === undefined)
      return yield* Effect.fail(new InteractionError("stale"));
    const result = yield* view.recovery.submit(view.target, record, answer);
    return withDetail(state, result.interaction);
  });
const retry = (view: View, id: string) =>
  Effect.gen(function* () {
    const result = yield* view.recovery.retry(view.target, id);
    return withDetail(yield* Ref.get(view.state), result.interaction);
  });
const openView = (
  services: Pick<View, "api" | "recovery">,
  target: InteractionTarget,
  emit: View["emit"],
) =>
  Effect.gen(function* () {
    const state = yield* Ref.make<InteractionViewState>({
      busy: false,
      recovery: [],
    });
    const closed = yield* Ref.make(false);
    const gate = yield* Semaphore.make(1);
    const run = yield* FiberSet.makeRuntime();
    yield* Effect.addFinalizer(() => Ref.set(closed, true));
    const view = { ...services, closed, emit, state, target: { ...target } };
    return {
      read: Ref.get(state),
      refresh: (cursor?: string) => action(view, gate, readPage(view, cursor)),
      retry: (id: string) => action(view, gate, retry(view, id)),
      run: (effect: Effect.Effect<void>) => {
        run(effect);
      },
      show: (id: string) => action(view, gate, show(view, id)),
      submit: (id: string, answer: InteractionAnswer) =>
        action(view, gate, submit(view, id, answer)),
    };
  });
export const makeInteractionOwner = Effect.gen(function* () {
  const api = yield* InteractionApi;
  const recovery = yield* makeInteractionRecovery(api);
  const run = yield* FiberSet.makeRuntime();
  return {
    open: (target: InteractionTarget, emit: View["emit"]) =>
      openView({ api, recovery }, target, emit),
    run,
  };
});
export type InteractionOwner = Effect.Success<typeof makeInteractionOwner>;
export type InteractionView = Effect.Success<
  ReturnType<InteractionOwner["open"]>
>;
