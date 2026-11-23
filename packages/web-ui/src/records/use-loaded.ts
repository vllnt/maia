import { useEffect, useState } from "react";

import { Effect } from "effect";

import { type Fault, launchEffect } from "../host/index.js";

/** One read of the Node, as a screen shows it. */
export type Loaded<TValue> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: TValue }
  | { readonly status: Fault };

const LOADING: Loaded<never> = { status: "loading" };

/**
 * Runs one read when the component mounts, or when `read` changes, and holds
 * its outcome. Keep `read` stable between renders.
 */
export const useLoaded = <TValue>(
  read: Effect.Effect<TValue, Fault>,
): Loaded<TValue> => {
  const [loaded, setLoaded] = useState<Loaded<TValue>>(LOADING);
  useEffect(
    () =>
      launchEffect(
        read.pipe(
          Effect.match({
            onFailure: (status): Loaded<TValue> => ({ status }),
            onSuccess: (value): Loaded<TValue> => ({ status: "ready", value }),
          }),
          Effect.flatMap((next) =>
            Effect.sync(() => {
              setLoaded(next);
            }),
          ),
        ),
      ),
    [read],
  );
  return loaded;
};
