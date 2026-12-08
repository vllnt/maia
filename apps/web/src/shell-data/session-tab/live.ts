"use client";

import { useMemo, useRef } from "react";

import { Effect } from "effect";

import { browserClipboard, copyText } from "../../clipboard";
import { type Fault, FAULT_MESSAGES } from "../../connection";
import {
  type LiveSource,
  shownAgain,
  useCommand,
  useConnectedPage,
  useFlow,
  useLiveSource,
  whenShown,
} from "../../host";
import type { ChangeFlow } from "../../preview-shell/node-flow";
import {
  type SessionTabRead,
  type SessionTabReading,
  STOP_SENT,
  stopReviewOf,
} from "../../preview-shell/session-tab";

import { confirmJobStop, previewJobStop } from "./background";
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

/** Stops one background job of the Session: the preview of the job asked, the dialog, then the receipt; `onDone` reads the tab again. */
const useJobStop = (
  sessionId: string,
  onDone: () => void,
): ChangeFlow<string> => {
  const asked = useRef<string>(undefined);
  const flow = useFlow({
    confirm: confirmJobStop,
    onDone,
    preview: () =>
      asked.current === undefined
        ? Effect.fail({ text: "Choose a job to stop." })
        : previewJobStop(sessionId, asked.current),
    receipt: () => STOP_SENT,
    review: stopReviewOf,
  });
  return {
    ...flow,
    ask: (jobId) => {
      asked.current = jobId;
      flow.onAsk();
    },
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
  const { refresh, state } = useLiveSource(source);
  const stopJob = useJobStop(sessionId, refresh);
  if (state.status === "ready") {
    return {
      copyPath,
      stopJob,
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
