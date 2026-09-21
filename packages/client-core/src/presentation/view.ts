import {
  type PresentationDirectoryResult,
  presentationDirectoryResultSchema,
} from "@maiaos/sdk";
import { Effect, FiberHandle, FiberSet, Ref, Semaphore } from "effect";

import {
  type DirectoryRequest,
  PresentationApi,
  PresentationError,
  type PresentationErrorReason,
  type PresentationService,
} from "./service.js";

export type DirectoryState = {
  readonly generation: number;
  readonly page?: PresentationDirectoryResult;
  readonly reason?: PresentationErrorReason;
  readonly status: "error" | "loading" | "ready";
};
type View = {
  readonly api: PresentationService;
  readonly closed: Ref.Ref<boolean>;
  readonly emit: (state: DirectoryState) => void;
  readonly gate: Semaphore.Semaphore;
  readonly request: FiberHandle.FiberHandle;
  readonly state: Ref.Ref<DirectoryState>;
  readonly viewId: string;
};
export type DirectorySelection = {
  readonly containerId: string;
  readonly generation: number;
  readonly revision: string;
};
const publish = (view: View, next: DirectoryState) =>
  Ref.set(view.state, next).pipe(
    Effect.andThen(
      Effect.sync(() => {
        view.emit(next);
      }),
    ),
  );
const deliver = (view: View, next: DirectoryState) =>
  view.gate
    .withPermits(1)(
      Effect.gen(function* () {
        if (yield* Ref.get(view.closed)) return false;
        if ((yield* Ref.get(view.state)).generation !== next.generation)
          return false;
        yield* Ref.set(view.state, next);
        return true;
      }),
    )
    .pipe(
      Effect.flatMap((accepted) =>
        Effect.gen(function* () {
          // Release admission before notifying observers so they can select or retry.
          if (
            !accepted ||
            (yield* Ref.get(view.closed)) ||
            (yield* Ref.get(view.state)) !== next
          )
            return;
          yield* Effect.sync(() => {
            view.emit(next);
          });
        }),
      ),
    );
const admitPage = (raw: unknown, expected: DirectoryRequest) =>
  Effect.try({
    catch: () => new PresentationError("invalid"),
    try: () => {
      const page = presentationDirectoryResultSchema.parse(raw);
      if (
        page.viewId !== expected.viewId ||
        page.generation !== expected.generation ||
        page.resources.items.length > 20
      )
        throw new PresentationError("invalid");
      return page;
    },
  });
const read = (view: View, input: DirectoryRequest) =>
  view.api.directory(input).pipe(
    Effect.flatMap((raw) => admitPage(raw, input)),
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
const revoke = (view: View) =>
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
const load = (view: View, afterCursor?: string) =>
  view.gate
    .withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        if (yield* Ref.get(view.closed)) return;
        const prior = yield* Ref.get(view.state);
        if (prior.generation >= 2_147_483_647) return yield* revoke(view);
        const generation = prior.generation + 1;
        yield* publish(view, { generation, status: "loading" });
        // An observer can revoke synchronously while receiving loading.
        if (yield* Ref.get(view.closed)) return;
        yield* FiberHandle.run(
          view.request,
          read(view, {
            generation,
            viewId: view.viewId,
            ...(afterCursor === undefined ? {} : { afterCursor }),
          }),
        );
      }),
    )
    .pipe(Effect.asVoid);
const select = (
  view: View,
  expected: DirectorySelection,
  selected: (id: string) => void,
) =>
  view.gate
    .withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        if (yield* Ref.get(view.closed)) return;
        const current = yield* Ref.get(view.state);
        if (
          current.status !== "ready" ||
          current.generation !== expected.generation ||
          !current.page?.resources.items.some(
            (item) =>
              item.id === expected.containerId &&
              item.revision === expected.revision,
          )
        )
          return;
        yield* Effect.sync(() => {
          selected(expected.containerId);
        });
      }),
    )
    .pipe(Effect.asVoid);
const controls = (
  view: View,
  run: (effect: Effect.Effect<void>) => unknown,
) => ({
  load: (cursor?: string) => load(view, cursor),
  read: Ref.get(view.state),
  revoke: revoke(view),
  run: (effect: Effect.Effect<void>) => {
    run(effect);
  },
  select: (expected: DirectorySelection, selected: (id: string) => void) =>
    select(view, expected, selected),
});
/** One scoped read and no queued user actions per mounted directory. */
export const makeDirectoryView = (emit: View["emit"]) =>
  Effect.gen(function* () {
    const api = yield* PresentationApi;
    const view: View = {
      api,
      closed: yield* Ref.make(false),
      emit,
      gate: yield* Semaphore.make(1),
      request: yield* FiberHandle.make(),
      state: yield* Ref.make<DirectoryState>({
        generation: 0,
        status: "loading",
      }),
      viewId: yield* api.identifier,
    };
    const run = yield* FiberSet.makeRuntime();
    yield* Effect.addFinalizer(() => Ref.set(view.closed, true));
    return controls(view, run);
  });
export type DirectoryView = Effect.Success<
  ReturnType<typeof makeDirectoryView>
>;
