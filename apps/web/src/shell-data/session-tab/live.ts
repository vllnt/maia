"use client";

import { useMemo } from "react";

import { Effect } from "effect";

import { browserClipboard, copyText } from "../../clipboard";
import { type Fault, FAULT_MESSAGES } from "../../connection";
import {
  type LiveSource,
  shownAgain,
  useCommand,
  useConnectedPage,
  useLiveSource,
  whenShown,
} from "../../host";
import type {
  SessionTabRead,
  SessionTabReading,
} from "../../preview-shell/session-tab";

import { readSessionTab } from "./programs";

const copyWorktreePath = (path: string) =>
  copyText(path).pipe(
    Effect.provide(browserClipboard),
    Effect.as("Path copied."),
    Effect.mapError(() => ({
      text: "The clipboard refused the copy. Select the path to copy it.",
    })),
  );

const useWorktreeCopy = () => {
  const { run, state } = useCommand<string>();
  return {
    ...(state.status === "done" ? { feedback: state.value } : {}),
    ...(state.status === "failed" ? { feedback: state.text } : {}),
    run: (path: string) => {
      run(copyWorktreePath(path));
    },
    running: state.status === "running",
  };
};

/** The Session tab's read of the Node: every 15 seconds while it shows, and at once when the page shows again. */
export const useLiveSessionTab = (sessionId: string): SessionTabRead => {
  const page = useConnectedPage();
  const copyPath = useWorktreeCopy();
  const source = useMemo(
    (): LiveSource<SessionTabReading, Fault> => ({
      every: "15 seconds",
      onDefect: "offline",
      read: Effect.andThen(whenShown, readSessionTab(sessionId)),
      wake: shownAgain,
    }),
    [sessionId],
  );
  const { state } = useLiveSource(source);
  if (state.status === "ready") {
    return {
      copyPath,
      ...(page?.ownNode ? { openEditor: true } : {}),
      status: "ready",
      // Keep the last tab details after a failed refresh, and hide its path.
      value:
        state.refreshFault === undefined
          ? state.value
          : { ...state.value, worktreePath: undefined },
    };
  }
  return state.status === "failed"
    ? { status: "failed", text: FAULT_MESSAGES[state.fault] }
    : { status: "loading" };
};
