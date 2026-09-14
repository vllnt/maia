import { Context, Effect } from "effect";

export type ManagedSessionSnapshot = {
  readonly id: string;
  readonly revision: string;
  readonly state: string;
};
export type ManagedSessionReads = {
  readonly list: () => Effect.Effect<
    { readonly items: readonly ManagedSessionSnapshot[] },
    unknown
  >;
  readonly show: (
    id: string,
  ) => Effect.Effect<{ readonly session: ManagedSessionSnapshot }, unknown>;
};
export class ManagedSessionService extends Context.Service<
  ManagedSessionService,
  ManagedSessionReads
>()("ManagedSessionReads") {}

export type ManagedSessionSelection = {
  readonly items: readonly ManagedSessionSnapshot[];
  readonly selected?: ManagedSessionSnapshot;
  readonly status: "error" | "loading" | "ready";
};

const readSelection = (selectedId?: string) =>
  Effect.gen(function* () {
    const reads = yield* ManagedSessionService;
    const page = yield* reads.list();
    const selected =
      selectedId === undefined
        ? undefined
        : (yield* reads.show(selectedId)).session;
    if (
      selected !== undefined &&
      (selected.id !== selectedId ||
        !page.items.some((item) => item.id === selected.id))
    )
      return yield* Effect.fail("Selection unavailable");
    return { items: page.items, selected, status: "ready" as const };
  });

const readSelectionResult = (selectedId?: string) =>
  readSelection(selectedId).pipe(
    Effect.catch(() => Effect.succeed({ items: [], status: "error" as const })),
  );

/** One mounted Workspace owns this projection; lists never select a target. */
export function makeManagedSessionSelection(
  publish: (state: ManagedSessionSelection) => void,
) {
  let generation = 0;
  let active = true;
  let state: ManagedSessionSelection = { items: [], status: "loading" };
  const emit = (next: ManagedSessionSelection) => {
    state = next;
    publish(next);
  };
  const load = (selectedId?: string) =>
    Effect.gen(function* () {
      if (!active) return;
      const own = ++generation;
      emit({ items: state.items, status: "loading" });
      const result = yield* readSelectionResult(selectedId);
      if (!active || own !== generation) return;
      emit(result);
    });
  return {
    dispose: () => {
      active = false;
    },
    refresh: () => Effect.suspend(() => load(state.selected?.id)),
    select: (id: string) =>
      Effect.suspend(() =>
        state.items.some((item) => item.id === id) ? load(id) : Effect.void,
      ),
  };
}
