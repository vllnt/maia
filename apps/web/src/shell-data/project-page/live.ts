"use client";

import { useMemo } from "react";

import { Clock } from "effect";

import { type Fault, FAULT_MESSAGES } from "../../connection";
import { type LiveSource, useFollowed, useLiveSource } from "../../host";
import type { PageRead, PagesRead } from "../../preview-shell/project-page";

import { readProjectPage, readProjectPages } from "./programs";

/** The wait after an answer before the next read: a routine's rebuild shows within it. */
const EVERY = "15 seconds";

/** The wait before the next read when the Node did not answer. */
const RETRY = "5 seconds";

/** One of the Project's pages, the Home by default, and its latest revisions, read again while the tab shows. */
export const useLiveProjectPage = (
  projectId: string,
  pageId?: string,
): PageRead => {
  const read = useMemo(
    () => readProjectPage(projectId, pageId),
    [pageId, projectId],
  );
  const { refresh, state } = useFollowed(read, "offline", {
    every: EVERY,
    retry: RETRY,
  });
  if (state.status === "ready")
    return { refresh, status: "ready", view: state.value };
  if (state.status === "failed")
    return {
      retry: refresh,
      status: "failed",
      text: FAULT_MESSAGES[state.fault],
    };
  return { status: "loading" };
};

/** The Project's pages, read again while the tab shows, so a page an agent adds appears. */
export const useLiveProjectPages = (projectId: string): PagesRead => {
  const read = useMemo(() => readProjectPages(projectId), [projectId]);
  const { refresh, state } = useFollowed(read, "offline", {
    every: EVERY,
    retry: RETRY,
  });
  if (state.status === "ready") return { pages: state.value, status: "ready" };
  if (state.status === "failed")
    return {
      retry: refresh,
      status: "failed",
      text: FAULT_MESSAGES[state.fault],
    };
  return { status: "loading" };
};

/** The clock, read every 30 seconds: the tab says how long ago in minutes. */
const CLOCK: LiveSource<number, Fault> = {
  every: "30 seconds",
  onDefect: "offline",
  read: Clock.currentTimeMillis,
};

export const useLivePageNow = (): number | undefined => {
  const { state } = useLiveSource(CLOCK);
  return state.status === "ready" ? state.value : undefined;
};
