import type { Metadata } from "next";

import {
  inboxFilterOf,
  InboxView,
} from "../../../../../src/preview-shell/inbox";

export const metadata: Metadata = { title: "Inbox" };

type WorkspaceParameters = { readonly workspaceId: string };

/**
 * The Workspace's Inbox (owner decision 31): questions and approvals the
 * Node holds in one queue; `?filter=mentions|approvals|assigned|done` opens
 * a tab.
 */
const InboxPage = async ({
  params,
  searchParams,
}: {
  readonly params: Promise<WorkspaceParameters>;
  readonly searchParams: Promise<{ readonly filter?: string }>;
}) => {
  const { workspaceId } = await params;
  const { filter } = await searchParams;
  return (
    <InboxView
      initialFilter={inboxFilterOf(filter)}
      key={filter ?? "all"}
      workspaceId={workspaceId}
    />
  );
};

export default InboxPage;
