import type {
  ProjectPage,
  ProjectPageHistoryResult,
  ProjectPageShowResult,
} from "@maiaos/sdk";

export const PROJECT = "project_01";
export const AT = "2026-12-05T10:00:00.000Z";
const LATER = "2026-12-05T10:15:00.000Z";

const person = { principal: { id: "person_owner", kind: "person" } } as const;
const agent = {
  agent: "release-keeper",
  name: "Release notes via routine Nightly digest",
  principal: { id: "person_owner", kind: "person" },
  routineId: "routine_nightly",
  sessionId: "session_keeper",
} as const;

/** The Home at revision 3, its last change by an Agent's Session, with one block of each type. */
export const HOME: ProjectPage = {
  blocks: [
    {
      body: { text: "Ship the CLI.\nKeep it\u0007 small." },
      id: "blk_about",
      keeper: "person:person_owner",
      purpose: "What the Project is for.",
      revision: "1",
      type: "markdown",
    },
    {
      body: {
        items: [
          { detail: "2 open", label: "Checks", tone: "yellow" },
          { label: "Release", link: "https://example.com/r", tone: "green" },
        ],
      },
      id: "blk_status",
      keeper: "agent:release-keeper",
      purpose: "Where the release stands.",
      revision: "2",
      type: "status",
    },
    {
      body: {
        columns: [
          { key: "name", label: "Name", type: "text" },
          { key: "count", label: "Count", type: "number" },
        ],
        rows: [["open PRs", 4]],
      },
      id: "blk_table",
      keeper: "agent:release-keeper",
      purpose: "Counts.",
      revision: "1",
      type: "table",
    },
    {
      body: {
        freshness: "PT1H",
        measuredAt: LATER,
        unit: "%",
        value: 92,
      },
      id: "blk_coverage",
      keeper: "agent:release-keeper",
      purpose: "Test coverage.",
      revision: "2",
      type: "metric",
    },
    {
      body: { items: [{ label: "Docs", url: "https://example.com/docs" }] },
      id: "blk_links",
      keeper: "node",
      purpose: "Where to read more.",
      revision: "1",
      type: "links",
    },
    {
      body: { operation: "session.list", view: "sessions" },
      id: "blk_sessions",
      keeper: "node",
      purpose: "The Project's Sessions.",
      revision: "1",
      type: "live",
    },
  ],
  createdAt: AT,
  id: PROJECT,
  order: 0,
  projectId: PROJECT,
  purpose: "The Project at a glance.",
  revision: "3",
  schemaVersion: "maia.page/v1",
  slug: "home",
  state: "active",
  structureRevision: "1",
  title: "Home",
  updatedAt: LATER,
  updatedBy: agent,
};

export const SHOWN: ProjectPageShowResult = {
  live: { ["blk_sessions"]: { refused: "role_denied" } },
  method: "project.page.show",
  metrics: { ["blk_coverage"]: { stale: false } },
  page: HOME,
  schema: "maia.page/v1",
  summary: "The Home page of the Project.",
};

export const HISTORY: ProjectPageHistoryResult = {
  entries: [
    {
      actor: agent,
      at: LATER,
      blockIds: ["blk_coverage", "blk_status"],
      commandId: "command_rebuild",
      diffSummary: "Set blk_coverage and blk_status.",
      operation: "project.page.patch",
      receiptId: "receipt_rebuild",
      revision: "3",
    },
    {
      actor: person,
      at: AT,
      blockIds: ["blk_about"],
      diffSummary: "Set blk_about.",
      operation: "project.page.patch",
      revision: "2",
    },
  ],
  method: "project.page.history",
  nextBeforeRevision: "2",
  pageId: PROJECT,
};
