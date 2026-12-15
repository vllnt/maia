import {
  PROJECT_PAGE_AGGREGATE_TYPE,
  PROJECT_PAGE_HOME_SLUG,
  type ProjectPageActor,
  type ProjectPageBlock,
} from "@maiaos/protocol";

import { storeConnection } from "../storage/transaction/index.js";

import {
  insertPageRow,
  insertRevisionRow,
  type NodeConnection,
  type PageRows,
  type PageSnapshot,
} from "./stored/index.js";

/** The Node made the default Home; no person or Session did. */
export const NODE_ACTOR: ProjectPageActor = {
  principal: { id: "node", kind: "node" },
};

type LiveBody = Extract<ProjectPageBlock, { type: "live" }>["body"];

const live = (
  id: string,
  body: LiveBody,
  purpose: string,
): ProjectPageBlock => ({
  body,
  id,
  keeper: "node",
  purpose,
  revision: "1",
  type: "live",
});

/**
 * The Home every Project starts with: what the Project is for, then what
 * needs a person and what is running. Migration v124 wrote the same layout
 * for the Projects that existed before it, with `blk_goal` bound to
 * `goal.show`, which a show evaluates as `goal.list`; a test keeps the two
 * equal but for that binding.
 */
export const DEFAULT_HOME: PageSnapshot = {
  blocks: [
    {
      body: {
        text: "Say in a few sentences what this Project is for and what done looks like.",
      },
      id: "blk_about",
      keeper: "node",
      purpose: "What this Project is for.",
      revision: "1",
      type: "markdown",
    },
    live(
      "blk_inbox",
      { operation: "inbox.list", view: "inbox" },
      "What waits for an answer from a person.",
    ),
    live(
      "blk_sessions",
      { operation: "session.list", view: "sessions" },
      "The Sessions at work in this Project.",
    ),
    live(
      "blk_goal",
      { operation: "goal.list", view: "goal" },
      "The goal and how close it is to done.",
    ),
    live(
      "blk_routines",
      { operation: "routine.list", view: "routines" },
      "What runs on a schedule, its next run and last result.",
    ),
    live(
      "blk_pull_requests",
      { operation: "pr.status", view: "pull-requests" },
      "Open pull requests and their checks.",
    ),
  ],
  purpose: "The Project at a glance: what it is for and what happens now.",
  state: "active",
  structureRevision: "1",
  title: "Home",
};

/**
 * The Home's id is its Project's id: it fits every id bound, one Project has
 * one Home, and a migration names it the same way. Other Pages get
 * `page_` and 32 hex digits.
 */
export const homePageId = (projectId: string): string => projectId;

const HOME_REVISION_SUMMARY = `created with ${String(DEFAULT_HOME.blocks.length)} blocks`;

const insertPageAggregate = (store: PageRows, pageId: string): void => {
  store
    .prepare(
      "INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision) VALUES (?, ?, 1)",
    )
    .run(PROJECT_PAGE_AGGREGATE_TYPE, pageId);
};

/**
 * Adds a new Project's Home at revision 1, in the caller's transaction. The
 * Project's own command carries the receipt and the event.
 */
export const insertHomePage = (
  database: NodeConnection,
  projectId: string,
  at: string,
): void => {
  const store = storeConnection(database);
  const pageId = homePageId(projectId);
  const blockIds = DEFAULT_HOME.blocks.map(({ id }) => id);
  insertPageRow(store, {
    blockRevisions: Object.fromEntries(blockIds.map((id) => [id, "1"])),
    createdAt: at,
    pageId,
    position: 0,
    projectId,
    slug: PROJECT_PAGE_HOME_SLUG,
  });
  insertRevisionRow(store, {
    actor: NODE_ACTOR,
    at,
    blockIds,
    diffSummary: HOME_REVISION_SUMMARY,
    operation: "project.create",
    pageId,
    revision: "1",
    snapshot: DEFAULT_HOME,
  });
  insertPageAggregate(store, pageId);
};
