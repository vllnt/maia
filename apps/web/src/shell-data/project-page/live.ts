"use client";

import { useMemo } from "react";

import {
  PROJECT_PAGE_AGGREGATE_TYPE,
  PROJECT_PAGE_ORDER_AGGREGATE_TYPE,
} from "@maiaos/protocol";
import { Clock } from "effect";

import { type Fault, FAULT_MESSAGES, followChanges } from "../../connection";
import {
  type LiveSource,
  useCommand,
  useFollowed,
  useLiveSource,
} from "../../host";
import type {
  HistoryRead,
  PageChanged,
  PageRead,
  PagesRead,
  PageWriter,
} from "../../preview-shell/project-page";

import {
  changeProjectPage,
  readOlderHistory,
  readProjectPage,
  readProjectPages,
} from "./programs";

/**
 * The page reads wake at each change of a page or of the pages' order, so
 * a page an agent adds or edits shows within about half a second; every 5
 * seconds while the change stream is down.
 */
const PACE = followChanges(
  { types: [PROJECT_PAGE_AGGREGATE_TYPE, PROJECT_PAGE_ORDER_AGGREGATE_TYPE] },
  "5 seconds",
);

const failedOf = (fault: Fault, retry: () => void) =>
  ({ retry, status: "failed", text: FAULT_MESSAGES[fault] }) as const;

/** One of the Project's pages, the Home by default, and its latest revisions, followed while the tab shows. */
export const useLiveProjectPage = (
  projectId: string,
  pageId?: string,
): PageRead => {
  const read = useMemo(
    () => readProjectPage(projectId, pageId),
    [pageId, projectId],
  );
  const { refresh, state } = useFollowed(read, "offline", PACE);
  if (state.status === "ready")
    return { refresh, status: "ready", view: state.value };
  if (state.status === "failed") return failedOf(state.fault, refresh);
  return { status: "loading" };
};

/** The Project's pages, archived ones too, followed while the tab shows, so a page an agent adds appears. */
export const useLiveProjectPages = (projectId: string): PagesRead => {
  const read = useMemo(() => readProjectPages(projectId), [projectId]);
  const { refresh, state } = useFollowed(read, "offline", PACE);
  if (state.status === "ready")
    return { pages: state.value, refresh, status: "ready" };
  if (state.status === "failed") return failedOf(state.fault, refresh);
  return { status: "loading" };
};

/** A page's revisions before `beforeRevision`: one chunk of the History drawer, read once. */
export const useLivePageHistory = (
  projectId: string,
  pageId: string,
  beforeRevision: string,
): HistoryRead => {
  const read = useMemo(
    () => readOlderHistory(projectId, pageId, beforeRevision),
    [beforeRevision, pageId, projectId],
  );
  const { refresh, state } = useFollowed(read, "offline");
  if (state.status === "ready") return { chunk: state.value, status: "ready" };
  if (state.status === "failed") return failedOf(state.fault, refresh);
  return { status: "loading" };
};

/** A person's changes to the Project's pages, one at a time, with the Node's words on a refusal. */
export const useLivePageWriter = (projectId: string): PageWriter => {
  const command = useCommand<PageChanged>();
  return useMemo(
    () => ({
      offered: true,
      reset: command.reset,
      run: (change, onDone) => {
        command.run(changeProjectPage(projectId, change), onDone);
      },
      state: command.state,
    }),
    [command, projectId],
  );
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
