import type { ProjectPage as Page, ProjectPageSummary } from "@maiaos/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "vitest";

import {
  type PageRead,
  type PageReader,
  PageReaderProvider,
  type PagesRead,
  type PageWriter,
} from "../../model";
import { ProjectHome } from "../home";

export const PROJECT = "project_01";
export const NOW = Date.parse("2026-12-05T10:20:00.000Z");
export const AT = "2026-12-05T10:00:00.000Z";
export const REBUILT = "2026-12-05T10:15:00.000Z";
export const AGENT = {
  agent: "Triage",
  principal: { id: "actor_local_user", kind: "person" },
  sessionId: "session_keeper",
} as const;
export const PERSON = {
  principal: { id: "actor_local_user", kind: "person" },
} as const;

export const HOME: Page = {
  blocks: [
    {
      body: { text: "Ship the page.\n<b>not markup</b>" },
      id: "blk_about",
      keeper: "agent:triage",
      purpose: "What the Project is for.",
      revision: "2",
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
      keeper: "agent:triage",
      purpose: "Where the release stands.",
      revision: "1",
      type: "status",
    },
    {
      body: { freshness: "PT1H", measuredAt: REBUILT, unit: "%", value: 92 },
      id: "blk_coverage",
      keeper: "agent:triage",
      purpose: "Test coverage.",
      revision: "1",
      type: "metric",
    },
    {
      body: { operation: "goal.list", view: "goal" },
      id: "blk_goals",
      keeper: "node",
      purpose: "The Project's goals.",
      revision: "1",
      type: "live",
    },
    {
      body: { operation: "goal.list", view: "table" },
      id: "blk_goal_table",
      keeper: "node",
      purpose: "The goals as a table.",
      revision: "1",
      type: "live",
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
  updatedAt: REBUILT,
  updatedBy: AGENT,
};

export const GOALS = {
  items: [
    {
      budget: { limit: 8, unit: "turns", used: 3 },
      dod: { done: 1, total: 2 },
      revision: "4",
      sessionId: "session_keeper",
      setAt: AT,
      state: "active",
      text: "Ship the live blocks.",
      version: 1,
    },
  ],
  method: "goal.list",
  projectId: PROJECT,
} as const;

export const READY: PageRead & { readonly status: "ready" } = {
  refresh: vi.fn(),
  status: "ready",
  view: {
    history: [
      {
        actor: AGENT,
        at: REBUILT,
        blockIds: ["blk_coverage"],
        diffSummary: "Set blk_coverage.",
        operation: "project.page.patch",
        revision: "3",
      },
      {
        actor: PERSON,
        at: AT,
        blockIds: ["blk_about"],
        diffSummary: "Set blk_about.",
        operation: "project.page.patch",
        revision: "2",
      },
    ],
    live: {
      blk_goal_table: {
        result: { items: [], method: "goal.list", projectId: PROJECT },
      },
      blk_goals: { result: GOALS },
      blk_sessions: { refused: "role_denied" },
    },
    metrics: { blk_coverage: { stale: false } },
    olderBefore: "2",
    page: HOME,
  },
};

export const STALE: PageRead = {
  ...READY,
  view: {
    ...READY.view,
    live: {
      ...READY.view.live,
      blk_goal_table: { result: GOALS },
    },
    metrics: { blk_coverage: { stale: true } },
  },
};

export const summaryOf = ({
  blocks: _blocks,
  ...page
}: Page): ProjectPageSummary => page;
export const pageNamed = (
  slug: string,
  title: string,
  { order = 1, state = "active" }: Partial<ProjectPageSummary> = {},
): ProjectPageSummary => ({
  ...summaryOf(HOME),
  id: `page_${slug}`,
  order,
  slug,
  state,
  title,
});
/** The Home and one other page, which the tests below open, so its blocks show as read. */
const WITH_BOARD: PagesRead = {
  pages: [summaryOf(HOME), pageNamed("board", "Board")],
  status: "ready",
};

export const READ_ONLY: PageWriter = {
  offered: false,
  reset: vi.fn(),
  run: vi.fn(),
  state: { status: "idle" },
};

export const readerOf = (
  read: PageRead,
  { pages = WITH_BOARD, writer = READ_ONLY }: Omit<Shown, "open"> = {},
): PageReader => ({
  useHistory: () => ({ status: "loading" }),
  useNow: () => NOW,
  usePage: () => read,
  usePages: () => pages,
  useWriter: () => writer,
});

export const homeOf = (openSlug?: string) => (
  <ProjectHome
    goals={<p>Goals line</p>}
    onOpenSlug={vi.fn()}
    projectId={PROJECT}
    sessions={<p>Sessions list</p>}
    {...(openSlug === undefined ? {} : { openSlug })}
  />
);

type Shown = {
  /** The open page's slug: the board by default, the Home for `null`. */
  readonly open?: null | string;
  readonly pages?: PagesRead;
  readonly writer?: PageWriter;
};

/** The Home tab with `pages` and the page `open` names, `read` as that page. */
export const markupOf = (
  read: PageRead,
  { open = "board", pages = WITH_BOARD, writer }: Shown = {},
) =>
  renderToStaticMarkup(
    <PageReaderProvider reader={readerOf(read, { pages, writer })}>
      {homeOf(open ?? undefined)}
    </PageReaderProvider>,
  );
