"use client";

import { type ReactNode, useMemo } from "react";

import { Effect } from "effect";

import { type Fault, FAULT_MESSAGES } from "../../connection";
import { type LiveSource, useHost, useLiveSource } from "../../host";
import {
  type SessionSearch,
  SessionSearchProvider,
} from "../../preview-shell/launcher";

import { readSessionSearch, type SearchFound } from "./search";

const IDLE: SessionSearch = { status: "idle" };

/**
 * The launcher's search of the page's Node and, where the host reaches
 * more, of its other Nodes: the hits for the words it sends, read once
 * after the pause and again for each new words; idle for none. The hits of
 * earlier words never show for later ones, because new words start a new
 * read.
 */
export const useLiveSessionSearch = (
  text: string | undefined,
  projectIds: readonly string[],
): SessionSearch => {
  const { nodes } = useHost();
  const projects = projectIds.join(" ");
  const source = useMemo(
    (): LiveSource<SearchFound, Fault> => ({
      onDefect: "offline",
      read:
        text === undefined || projects === ""
          ? Effect.succeed({ hits: [], silent: [] })
          : readSessionSearch(text, projects.split(" "), nodes),
    }),
    [nodes, projects, text],
  );
  const { state } = useLiveSource(source);
  if (text === undefined) return IDLE;
  if (state.status === "ready") return { ...state.value, status: "ready" };
  if (state.status === "failed")
    return { status: "failed", text: FAULT_MESSAGES[state.fault] };
  return { status: "loading" };
};

/** Gives the launcher the Node's search on a live page, and a search that finds nothing on any other. */
export const LiveSessionSearch = ({
  children,
  live,
}: {
  readonly children: ReactNode;
  readonly live: boolean;
}) => (
  <SessionSearchProvider {...(live ? { searcher: useLiveSessionSearch } : {})}>
    {children}
  </SessionSearchProvider>
);
