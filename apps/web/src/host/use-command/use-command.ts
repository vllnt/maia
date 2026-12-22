"use client";

import { useEffect, useMemo, useState } from "react";

import { Effect } from "effect";

import type { Connection, WriteFailure } from "../../connection";
import { useHost } from "../context";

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
  /** Forgets the last answer, so a failure's words leave the screen; a run still in flight no longer answers. */
  readonly reset: () => void;
  /**
   * Runs a program in the page's runtime. A run already in flight keeps
   * going, since a change it sent may land, but the screen drops its answer:
   * the state and `onDone` follow the last run alone. `onDone` runs with the
   * value when that program succeeds.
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

/** Which run of a command may still answer: `start` begins a run and tells whether that run is still the last one; `drop` ends every run so far. */
type Turns = {
  readonly drop: () => void;
  readonly start: () => () => boolean;
};

const makeTurns = (): Turns => {
  let last = 0;
  return {
    drop: () => {
      last += 1;
    },
    start: () => {
      last += 1;
      const mine = last;
      return () => mine === last;
    },
  };
};

/** A screen's command runner: its runs and resets, and `leave`, which the screen calls as it unmounts. */
export type CommandRunner<TValue> = Pick<Command<TValue>, "reset" | "run"> & {
  /** Drops the answer of every run in flight, state and `onDone` alike, and sets nothing: the screen left. */
  readonly leave: () => void;
};

/**
 * One command's runs and resets, outside React: a run's answer sets the
 * state and calls `onDone` while no later run, reset or leave came, so a
 * late answer never overwrites a newer one, nor moves a person who left the
 * screen. `useCommand` keeps one per screen.
 */
export const makeCommandRunner = <TValue>(
  runtime: {
    readonly runFork: (
      program: Effect.Effect<void, never, Connection>,
    ) => unknown;
  },
  setState: (state: CommandState<TValue>) => void,
): CommandRunner<TValue> => {
  const turns = makeTurns();
  return {
    leave: turns.drop,
    reset: () => {
      turns.drop();
      setState(IDLE);
    },
    run: (program, onDone) => {
      const isLast = turns.start();
      setState(RUNNING);
      runtime.runFork(
        Effect.flatMap(settled(program), (next) =>
          Effect.sync(() => {
            if (!isLast()) return;
            setState(next);
            if (next.status === "done") onDone?.(next.value);
          }),
        ),
      );
    },
  };
};

/**
 * Runs commands of the Node for a screen and follows how the last one went.
 * The program does the work; this hook holds the state, so the screen
 * renders `state` and calls `run` from a handler.
 */
export const useCommand = <TValue>(): Command<TValue> => {
  const { runtime } = useHost();
  const [state, setState] = useState<CommandState<TValue>>(IDLE);
  const { leave, reset, run } = useMemo(
    () => makeCommandRunner<TValue>(runtime, setState),
    [runtime],
  );
  useEffect(() => leave, [leave]);
  return useMemo(() => ({ reset, run, state }), [reset, run, state]);
};
