import { useEffect, useMemo, useState } from "react";

import type { InteractionTarget } from "@maiaos/client-core/interaction";
import {
  type InteractionOwner,
  type InteractionView,
  type InteractionViewState,
  makeInteractionOwner,
} from "@maiaos/client-core/interaction-view";
import { Effect, Fiber, Stream } from "effect";

import { createPlatformInteractionLayer } from "../../platform/platform-interaction";
import { interactionActivity } from "../../platform/platform-interaction-activity";

export const useInteractionOwner = () => {
  const [owner, setOwner] = useState<InteractionOwner>();
  useEffect(() => {
    let current = true;
    const fiber = Effect.runFork(
      Effect.gen(function* () {
        const owned = yield* makeInteractionOwner;
        yield* Effect.sync(() => {
          if (current) setOwner(owned);
        });
        yield* Effect.never;
      }).pipe(Effect.provide(createPlatformInteractionLayer()), Effect.scoped),
    );
    return () => {
      current = false;
      Effect.runFork(Fiber.interrupt(fiber));
    };
  }, []);
  return owner;
};
const useActivity = () => {
  const [activity, setActivity] = useState({ visible: false });
  useEffect(() => {
    let current = true;
    const fiber = Effect.runFork(
      Stream.runForEach(interactionActivity, (value) =>
        Effect.sync(() => {
          if (current) setActivity(value);
        }),
      ),
    );
    return () => {
      current = false;
      Effect.runFork(Fiber.interrupt(fiber));
    };
  }, []);
  return activity;
};
type Binding = {
  readonly active: boolean;
  readonly owner?: InteractionOwner;
  readonly target: InteractionTarget;
};
type Owned<TValue> = {
  readonly binding: Binding;
  readonly owner: InteractionOwner;
  readonly target: InteractionTarget;
  readonly value: TValue;
};
const open = (
  owner: InteractionOwner,
  target: InteractionTarget,
  observers: {
    readonly controls: (view: InteractionView) => void;
    readonly state: (view: InteractionViewState) => void;
  },
) =>
  Effect.gen(function* () {
    const view = yield* owner.open(target, observers.state);
    yield* Effect.sync(() => {
      observers.controls(view);
    });
    yield* Effect.never;
  }).pipe(Effect.scoped);
const mountView = (
  binding: Binding,
  observers: {
    readonly controls: (value: Owned<InteractionView>) => void;
    readonly state: (value: Owned<InteractionViewState>) => void;
  },
) => {
  const { active, owner, target } = binding;
  if (!active || owner === undefined) return;
  let current = true;
  const fiber = owner.run(
    open(owner, target, {
      controls: (value) => {
        if (current) observers.controls({ binding, owner, target, value });
      },
      state: (value) => {
        if (current) observers.state({ binding, owner, target, value });
      },
    }),
  );
  return () => {
    current = false;
    Effect.runFork(Fiber.interrupt(fiber));
  };
};
const currentSnapshot = <TValue>(
  snapshot: Owned<TValue> | undefined,
  owner: InteractionOwner | undefined,
  target: InteractionTarget,
) =>
  snapshot?.owner === owner && snapshot?.target === target
    ? snapshot.value
    : undefined;

export const useInteractionView = (
  owner: InteractionOwner | undefined,
  target: InteractionTarget,
  visible = true,
) => {
  const activity = useActivity();
  const active = activity.visible && visible;
  // A reopened surface must never enable controls belonging to a disposed view.
  const binding = useMemo(
    () => ({ active, owner, target }),
    [active, owner, target],
  );
  const [controls, setControls] = useState<Owned<InteractionView>>();
  const [snapshot, setSnapshot] = useState<Owned<InteractionViewState>>();
  useEffect(() => {
    return mountView(binding, {
      controls: setControls,
      state: setSnapshot,
    });
  }, [binding]);
  const view =
    active && controls?.binding === binding ? controls.value : undefined;
  useEffect(() => {
    view?.run(view.refresh());
  }, [activity, view]);
  return { state: currentSnapshot(snapshot, owner, target), view };
};
