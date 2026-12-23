import { Effect, FiberHandle, FiberSet, Option, Ref, Semaphore } from "effect";

import type {
  DirectoryRequest,
  PresentationError,
  PresentationErrorReason,
} from "../service/index.js";

export type CollectionState<TPage> = {
  readonly generation: number;
  readonly page?: TPage;
  readonly reason?: PresentationErrorReason;
  readonly status: "error" | "loading" | "ready";
};
type Profile<TPage, TSelection, TTarget> = {
  readonly identifier: Effect.Effect<string, PresentationError>;
  /**
   * Settles a fresh page against the one on screen. It runs under the gate for
   * the current generation, so a view that patches its page never loses a
   * newer row to a read that began earlier.
   */
  readonly merge?: (fresh: TPage, current?: TPage) => TPage;
  readonly read: (
    input: DirectoryRequest,
  ) => Effect.Effect<TPage, PresentationError>;
  readonly selected: (
    page: TPage,
    selection: TSelection,
  ) => Option.Option<TTarget>;
};
type View<TPage, TSelection, TTarget> = {
  readonly closed: Ref.Ref<boolean>;
  readonly cursor: Ref.Ref<Option.Option<string>>;
  readonly emit: (state: CollectionState<TPage>) => void;
  readonly gate: Semaphore.Semaphore;
  readonly profile: Profile<TPage, TSelection, TTarget>;
  readonly request: FiberHandle.FiberHandle;
  readonly state: Ref.Ref<CollectionState<TPage>>;
  readonly viewId: string;
};
const publish = <TPage, TSelection, TTarget>(
  view: View<TPage, TSelection, TTarget>,
  next: CollectionState<TPage>,
) =>
  Ref.set(view.state, next).pipe(
    Effect.andThen(
      Effect.sync(() => {
        view.emit(next);
      }),
    ),
  );
/** Emits `state` unless the view closed or moved on while it waited. */
const announce = <TPage, TSelection, TTarget>(
  view: View<TPage, TSelection, TTarget>,
  state: CollectionState<TPage>,
) =>
  Effect.gen(function* () {
    if ((yield* Ref.get(view.closed)) || (yield* Ref.get(view.state)) !== state)
      return;
    yield* Effect.sync(() => {
      view.emit(state);
    });
  });
const deliver = <TPage, TSelection, TTarget>(
  view: View<TPage, TSelection, TTarget>,
  next: CollectionState<TPage>,
) =>
  view.gate
    .withPermits(1)(
      Effect.gen(function* () {
        if (yield* Ref.get(view.closed)) return Option.none();
        const current = yield* Ref.get(view.state);
        if (current.generation !== next.generation) return Option.none();
        const settled =
          next.page === undefined || view.profile.merge === undefined
            ? next
            : { ...next, page: view.profile.merge(next.page, current.page) };
        yield* Ref.set(view.state, settled);
        return Option.some(settled);
      }),
    )
    .pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (settled) => announce(view, settled),
        }),
      ),
    );
/**
 * Changes the page on screen in place, under the same generation, so a view
 * can apply one committed row without a read of the whole page. A view with no
 * page yet, or whose `change` returns the page unchanged, emits nothing.
 */
const patch = <TPage, TSelection, TTarget>(
  view: View<TPage, TSelection, TTarget>,
  change: (page: TPage) => TPage,
) =>
  view.gate
    .withPermits(1)(
      Effect.gen(function* () {
        if (yield* Ref.get(view.closed)) return Option.none();
        const current = yield* Ref.get(view.state);
        if (current.page === undefined) return Option.none();
        const page = change(current.page);
        if (page === current.page) return Option.none();
        const next = { ...current, page };
        yield* Ref.set(view.state, next);
        return Option.some(next);
      }),
    )
    .pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (next) => announce(view, next),
        }),
      ),
    );
const revoke = <TPage, TSelection, TTarget>(
  view: View<TPage, TSelection, TTarget>,
) =>
  Effect.gen(function* () {
    yield* Ref.set(view.closed, true);
    const current = yield* Ref.get(view.state);
    yield* publish(view, {
      generation: current.generation,
      reason: "invalid",
      status: "error",
    });
    yield* FiberHandle.clear(view.request);
  });
const read = <TPage, TSelection, TTarget>(
  view: View<TPage, TSelection, TTarget>,
  input: DirectoryRequest,
) =>
  view.profile.read(input).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        deliver(view, {
          generation: input.generation,
          reason: error.reason,
          status: "error",
        }),
      onSuccess: (page) =>
        deliver(view, { generation: input.generation, page, status: "ready" }),
    }),
  );
/** The state of a read in flight; a refresh keeps its page shown. */
const loadingOf = <TPage>(
  generation: number,
  keep?: TPage,
): CollectionState<TPage> => ({
  generation,
  ...(keep === undefined ? {} : { page: keep }),
  status: "loading",
});
/**
 * Starts one read under the gate; a refresh keeps the current page shown. A
 * quiet start keeps the state on screen, so it emits no `loading` until the
 * read settles.
 */
const start = <TPage, TSelection, TTarget>(
  view: View<TPage, TSelection, TTarget>,
  input: {
    readonly afterCursor?: string;
    readonly keep?: TPage;
    readonly quiet?: boolean;
  },
) =>
  Effect.gen(function* () {
    const prior = yield* Ref.get(view.state);
    if (prior.generation >= 2_147_483_647) return yield* revoke(view);
    const generation = prior.generation + 1;
    yield* Ref.set(view.cursor, Option.fromUndefinedOr(input.afterCursor));
    const loading = loadingOf(generation, input.keep);
    yield* input.quiet === true
      ? Ref.set(view.state, loading)
      : publish(view, loading);
    if (yield* Ref.get(view.closed)) return;
    yield* FiberHandle.run(
      view.request,
      read(view, {
        generation,
        viewId: view.viewId,
        ...(input.afterCursor === undefined
          ? {}
          : { afterCursor: input.afterCursor }),
      }),
    );
  });
const load = <TPage, TSelection, TTarget>(
  view: View<TPage, TSelection, TTarget>,
  input: { readonly afterCursor?: string; readonly quiet?: boolean } = {},
) =>
  view.gate
    .withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        if (yield* Ref.get(view.closed)) return;
        yield* start(view, input);
      }),
    )
    .pipe(Effect.asVoid);
/**
 * Rereads the page on screen under a new generation. A refresh starts from a
 * ready page; a read in flight or an error keeps its own recovery path.
 */
const refresh = <TPage, TSelection, TTarget>(
  view: View<TPage, TSelection, TTarget>,
) =>
  view.gate
    .withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        if (yield* Ref.get(view.closed)) return;
        const prior = yield* Ref.get(view.state);
        if (prior.status !== "ready" || prior.page === undefined) return;
        const afterCursor = Option.getOrUndefined(yield* Ref.get(view.cursor));
        yield* start(view, {
          ...(afterCursor === undefined ? {} : { afterCursor }),
          keep: prior.page,
        });
      }),
    )
    .pipe(Effect.asVoid);
const select = <
  TPage,
  TSelection extends { readonly generation: number },
  TTarget,
>(
  view: View<TPage, TSelection, TTarget>,
  expected: TSelection,
  selected: (target: TTarget) => void,
) =>
  view.gate
    .withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        if (yield* Ref.get(view.closed)) return;
        const current = yield* Ref.get(view.state);
        if (
          current.status !== "ready" ||
          current.generation !== expected.generation ||
          current.page === undefined
        )
          return;
        const target = view.profile.selected(current.page, expected);
        if (Option.isNone(target)) return;
        yield* Effect.sync(() => {
          selected(target.value);
        });
      }),
    )
    .pipe(Effect.asVoid);
export type CollectionView<
  TPage,
  TSelection extends { readonly generation: number },
  TTarget,
> = {
  readonly load: (cursor?: string) => Effect.Effect<void>;
  /** Reads the page again from any state without emitting `loading`; the state on screen stays until the read settles. */
  readonly loadQuietly: Effect.Effect<void>;
  readonly patch: (change: (page: TPage) => TPage) => Effect.Effect<void>;
  readonly read: Effect.Effect<CollectionState<TPage>>;
  readonly refresh: Effect.Effect<void>;
  readonly revoke: Effect.Effect<void>;
  readonly run: (effect: Effect.Effect<void>) => void;
  readonly select: (
    expected: TSelection,
    selected: (target: TTarget) => void,
  ) => Effect.Effect<void>;
};
const controls = <
  TPage,
  TSelection extends { readonly generation: number },
  TTarget,
>(
  view: View<TPage, TSelection, TTarget>,
  run: (effect: Effect.Effect<void>) => unknown,
): CollectionView<TPage, TSelection, TTarget> => ({
  load: (cursor?: string) =>
    load(view, cursor === undefined ? {} : { afterCursor: cursor }),
  loadQuietly: load(view, { quiet: true }),
  patch: (change) => patch(view, change),
  read: Ref.get(view.state),
  refresh: refresh(view),
  revoke: revoke(view),
  run: (effect: Effect.Effect<void>) => {
    run(effect);
  },
  select: (expected, selected) => select(view, expected, selected),
});
/**
 * Shared ownership of one paged read: a generation per read that drops the
 * result of an older read, one read in flight, and a revoke. The portfolio
 * presentations and the records views build on it.
 */
export const makeCollectionView = <
  TPage,
  TSelection extends { readonly generation: number },
  TTarget,
>(
  profile: Profile<TPage, TSelection, TTarget>,
  emit: (state: CollectionState<TPage>) => void,
) =>
  Effect.gen(function* () {
    const view: View<TPage, TSelection, TTarget> = {
      closed: yield* Ref.make(false),
      cursor: yield* Ref.make(Option.none<string>()),
      emit,
      gate: yield* Semaphore.make(1),
      profile,
      request: yield* FiberHandle.make(),
      state: yield* Ref.make<CollectionState<TPage>>({
        generation: 0,
        status: "loading",
      }),
      viewId: yield* profile.identifier,
    };
    const run = yield* FiberSet.makeRuntime();
    yield* Effect.addFinalizer(() => Ref.set(view.closed, true));
    return controls(view, run);
  });
