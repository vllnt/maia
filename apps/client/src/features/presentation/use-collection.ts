import { useEffect, useMemo, useState } from "react";

import type {
  CollectionState,
  CollectionView,
  PresentationApi,
  PresentationError,
} from "@maiaos/client-core/presentation";
import { Effect, Fiber, type Scope } from "effect";

import { createPlatformPresentationLayer } from "../../platform/presentation";

import { fault, type Mount, publish, type Snapshot } from "./lifecycle";

type Selection = { readonly generation: number };
type Factory<TPage, TSelection extends Selection, TTarget> = (
  emit: (state: CollectionState<TPage>) => void,
) => Effect.Effect<
  CollectionView<TPage, TSelection, TTarget>,
  PresentationError,
  PresentationApi | Scope.Scope
>;
const open = <TPage, TSelection extends Selection, TTarget>(
  mount: Mount<TPage, TSelection, TTarget>,
  make: Factory<TPage, TSelection, TTarget>,
) =>
  Effect.gen(function* () {
    mount.view = yield* make((state) => {
      publish(mount, state);
    });
    yield* mount.view.load();
    yield* Effect.never;
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        publish(mount, {
          generation: 0,
          reason: error.reason,
          status: "error",
        });
      }),
    ),
    Effect.provide(createPlatformPresentationLayer()),
    Effect.scoped,
  );
const controls = <TPage, TSelection extends Selection, TTarget>(
  owned?: Snapshot<TPage, TSelection, TTarget>,
) => ({
  fault: () => {
    fault(owned);
  },
  load: (cursor?: string) => {
    const mount = owned?.mount;
    if (mount?.active && mount.view) mount.view.run(mount.view.load(cursor));
  },
  select: (expected: TSelection, selected: (target: TTarget) => void) => {
    const mount = owned?.mount;
    if (mount?.active && mount.view)
      mount.view.run(mount.view.select(expected, selected));
  },
  state: owned?.state,
});
const mountCollection = <TPage, TSelection extends Selection, TTarget>(
  binding: { readonly make: Factory<TPage, TSelection, TTarget> },
  emit: Mount<TPage, TSelection, TTarget>["emit"],
) => {
  const mount: Mount<TPage, TSelection, TTarget> = {
    active: true,
    binding,
    emit,
  };
  const fiber = Effect.runFork(open(mount, binding.make));
  return () => {
    mount.active = false;
    Effect.runFork(Fiber.interrupt(fiber));
  };
};
export const useCollection = <TPage, TSelection extends Selection, TTarget>(
  make: Factory<TPage, TSelection, TTarget>,
) => {
  const [epoch, setEpoch] = useState(0);
  const binding = useMemo(() => ({ epoch, make }), [epoch, make]);
  const [snapshot, setSnapshot] =
    useState<Snapshot<TPage, TSelection, TTarget>>();
  useEffect(() => mountCollection(binding, setSnapshot), [binding]);
  const owned =
    snapshot?.mount.binding === binding &&
    (snapshot.mount.active || snapshot.state.status === "error")
      ? snapshot
      : undefined;
  return {
    ...controls(owned),
    epoch,
    recover: () => {
      setEpoch((value) => value + 1);
    },
  };
};
