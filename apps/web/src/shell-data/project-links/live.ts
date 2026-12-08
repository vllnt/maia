"use client";

import { useMemo, useRef } from "react";

import { Effect } from "effect";

import { type Fault, FAULT_MESSAGES } from "../../connection";
import {
  type LiveSource,
  useFlow,
  useFollowed,
  useHost,
  useLiveSource,
} from "../../host";
import type { ChangeFlow } from "../../preview-shell/node-flow";
import type {
  LinkRequest,
  LinksRead,
  LinksReader,
  ProjectLinks,
} from "../../preview-shell/project-settings";

import {
  confirmLinkChange,
  previewLinkChange,
  readProjectLinks,
  suggestedFolders,
} from "./commands";
import { linkChangeReceipt, linkChangeReview } from "./reviews";

/** How often the Links section reads every machine again. */
const EVERY = "15 seconds";

/** The Links section's read of every machine's Node, merged. */
const useLiveLinks: LinksReader["useLinks"] = ({ projectId, workspaceId }) => {
  const { nodes } = useHost();
  const source = useMemo(
    (): LiveSource<ProjectLinks, Fault> => ({
      every: EVERY,
      onDefect: "offline",
      read: readProjectLinks(nodes, { projectId, workspaceId }),
    }),
    [nodes, projectId, workspaceId],
  );
  const { refresh, state } = useLiveSource(source);
  if (state.status === "ready")
    return { links: state.value, refresh, status: "ready" };
  if (state.status === "failed")
    return { status: "failed", text: FAULT_MESSAGES[state.fault] };
  return { status: "loading" } satisfies LinksRead;
};

/** The folders one machine's Node suggests, read once per machine picked. */
const useLiveSuggestions: LinksReader["useSuggestions"] = (node) => {
  const { nodes } = useHost();
  const program = useMemo(() => suggestedFolders(nodes, node), [nodes, node]);
  const { state } = useFollowed(program, "offline");
  return state.status === "ready" ? state.value : [];
};

/** The Links section's reads through the page's Nodes. */
export const LIVE_LINKS_READER: LinksReader = {
  useLinks: useLiveLinks,
  useSuggestions: useLiveSuggestions,
};

/**
 * One link change on the machine it names: that Node's preview, the
 * person's confirmation, then the same Node's receipt. `onDone` (the
 * section's read) shows the answer at once.
 */
export const useLiveProjectLinkChange = (): ChangeFlow<LinkRequest> => {
  const { nodes } = useHost();
  const request = useRef<LinkRequest | undefined>(undefined);
  const flow = useFlow({
    confirm: (preview) => confirmLinkChange(nodes, preview),
    onDone: () => {
      request.current?.onDone?.();
    },
    preview: () =>
      request.current === undefined
        ? Effect.fail({ text: "Nothing to change yet." })
        : previewLinkChange(nodes, request.current),
    receipt: linkChangeReceipt,
    review: linkChangeReview,
  });
  return {
    ...flow,
    ask: (next) => {
      request.current = next;
      flow.onAsk();
    },
  };
};
