import { type ReactNode, useEffect, useMemo, useState } from "react";

import {
  type Boot,
  type BootState,
  makeBoot,
  type NodeLifecycle,
} from "@maiaos/client-core/boot";
import { Effect, Stream } from "effect";

import {
  createPlatformNodeLifecycle,
  createPlatformReadySignal,
} from "../../platform";
import { launchEffect } from "../../platform/runtime";
import { InlineState } from "../../ui/molecules";

import { bootLine } from "./copy";

/** One boot sequence for the window's lifetime, mirrored into React. */
const useBoot = (lifecycle?: NodeLifecycle) => {
  const [boot, setBoot] = useState<Boot>();
  const [state, setState] = useState<BootState>({ phase: "checking" });
  useEffect(() => {
    if (lifecycle === undefined) return;
    return launchEffect(
      Effect.scoped(
        Effect.gen(function* () {
          const started = yield* makeBoot(lifecycle);
          yield* Effect.sync(() => {
            setBoot(started);
          });
          yield* Stream.runForEach(started.changes, (next) =>
            Effect.sync(() => {
              setState(next);
            }),
          );
        }),
      ),
    );
  }, [lifecycle]);
  return { boot, state };
};

/**
 * Tells the Desktop host once that the root mounted, whatever state the Node
 * is in: a build that renders has booted. It never runs if the module threw.
 */
const useReadySignal = () => {
  useEffect(() => {
    const signal = createPlatformReadySignal();
    return signal === undefined ? undefined : launchEffect(signal);
  }, []);
};

/**
 * Mounts the routes once the Desktop host reports a ready Node, so no
 * page reads a Node that is still starting. Platforms that supervise no
 * Node mount at once and show their own unavailable states.
 */
export function BootGate({ children }: { readonly children: ReactNode }) {
  const lifecycle = useMemo(() => createPlatformNodeLifecycle(), []);
  const { boot, state } = useBoot(lifecycle);
  useReadySignal();
  if (lifecycle === undefined || state.phase === "ready") return children;
  const start =
    state.phase === "stopped" && boot !== undefined
      ? {
          label: "Start Maia",
          onPress: () => {
            launchEffect(boot.restart);
          },
        }
      : undefined;
  return (
    <InlineState
      busy={state.phase !== "stopped"}
      text={bootLine(state)}
      {...(start === undefined ? {} : { action: start })}
    />
  );
}
