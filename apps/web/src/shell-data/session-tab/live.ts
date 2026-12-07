"use client";

import { useMemo } from "react";

import { Effect } from "effect";

import { type Fault, FAULT_MESSAGES } from "../../connection";
import {
  type LiveSource,
  shownAgain,
  useLiveSource,
  whenShown,
} from "../../host";
import type {
  SessionTabRead,
  SessionTabReading,
} from "../../preview-shell/session-tab";

import { readSessionTab } from "./programs";

/** The Session tab's read of the Node: every 15 seconds while it shows, and at once when the page shows again. */
export const useLiveSessionTab = (sessionId: string): SessionTabRead => {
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
  if (state.status === "ready") return { status: "ready", value: state.value };
  return state.status === "failed"
    ? { status: "failed", text: FAULT_MESSAGES[state.fault] }
    : { status: "loading" };
};
