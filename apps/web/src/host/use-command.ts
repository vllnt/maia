"use client";

import { useCallback, useMemo, useState } from "react";

import { Effect } from "effect";

import type { Connection, WriteFailure } from "../connection";

import { useHost } from "./context";

/** Where one command stands: not started, in flight, answered, or refused with the Node's words. */
export type CommandState<TValue> =
  | {
      /** The Node's own words, folded under `text` when a page says it plainer. */
      readonly detail?: string;
      readonly status: "failed";
      readonly text: string;
    }
  | { readonly status: "done"; readonly value: TValue }
  | { readonly status: "idle" }
  | { readonly status: "running" };

/** What a screen does with one command at a time. */
export type Command<TValue> = {
  /** Forgets the last answer, so a failure's words leave the screen. */
  readonly reset: () => void;
  /**
   * Runs a program in the page's runtime; a command already running is not
   * stopped. `onDone` runs with the value when the program succeeds.
   */
  readonly run: (
    program: Effect.Effect<TValue, WriteFailure, Connection>,
    onDone?: (value: TValue) => void,
  ) => void;
  readonly state: CommandState<TValue>;
};

const IDLE = { status: "idle" } as const;
const RUNNING = { status: "running" } as const;

/** The program as the state it leaves: its value, or the Node's words for the failure. */
const settled = <TValue>(
  program: Effect.Effect<TValue, WriteFailure, Connection>,
) =>
  Effect.match(program, {
    onFailure: ({ detail, text }): CommandState<TValue> => ({
      ...(detail === undefined ? {} : { detail }),
      status: "failed",
      text,
    }),
    onSuccess: (value): CommandState<TValue> => ({ status: "done", value }),
  });

/**
 * Runs commands of the Node for a screen and follows how the last one went.
 * The program does the work; this hook holds the state, so the screen
 * renders `state` and calls `run` from a handler.
 */
export const useCommand = <TValue>(): Command<TValue> => {
  const { runtime } = useHost();
  const [state, setState] = useState<CommandState<TValue>>(IDLE);
  const reset = useCallback(() => {
    setState(IDLE);
  }, []);
  const run = useCallback(
    (
      program: Effect.Effect<TValue, WriteFailure, Connection>,
      onDone?: (value: TValue) => void,
    ) => {
      setState(RUNNING);
      runtime.runFork(
        Effect.flatMap(settled(program), (next) =>
          Effect.sync(() => {
            setState(next);
            if (next.status === "done") onDone?.(next.value);
          }),
        ),
      );
    },
    [runtime],
  );
  return useMemo(() => ({ reset, run, state }), [reset, run, state]);
};
