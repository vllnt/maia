import { useRef } from "react";

import { Effect } from "effect";

import { launchEffect } from "../../host/index.js";

/**
 * Runs one program at a time for a screen: `launch` does nothing while an
 * earlier program runs, so a double click sends one request. `busy` says
 * whether one runs.
 */
export const useSingleFlight = () => {
  const running = useRef(false);
  return {
    busy: () => running.current,
    launch: (program: Effect.Effect<void>) => {
      if (running.current) return;
      running.current = true;
      launchEffect(
        Effect.ensuring(
          program,
          Effect.sync(() => {
            running.current = false;
          }),
        ),
      );
    },
  };
};
