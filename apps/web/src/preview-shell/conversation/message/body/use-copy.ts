"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { Effect } from "effect";

import {
  type CopyFailed,
  type CopyState,
  copyWithFeedback,
} from "../clipboard";
import { type MessageServices, useMessageRuntime } from "../clipboard";

/**
 * Runs copy programs in the message runtime and keeps, for a moment, what
 * the last one showed. A new copy replaces the one before; leaving stops it.
 */
export const useCopy = () => {
  const runtime = useMessageRuntime();
  const [state, setState] = useState<CopyState>();
  const cancel = useRef<(() => void) | undefined>(undefined);
  useEffect(
    () => () => {
      cancel.current?.();
    },
    [],
  );
  const copy = useCallback(
    (
      key: string,
      program: Effect.Effect<void, CopyFailed, MessageServices>,
    ) => {
      if (runtime === undefined) return;
      cancel.current?.();
      cancel.current = runtime.runCallback(
        copyWithFeedback(key, program, setState),
      );
    },
    [runtime],
  );
  return { copy, state };
};
