import {
  INBOX_SCHEMA_VERSION,
  type ProjectPage as Page,
  type ProjectPageSummary,
} from "@maiaos/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { PreviewStoreProvider } from "../../frame";
import { PREVIEW_DATA } from "../../testing/workspace";
import {
  agoOf,
  archivedPagesOf,
  authorOf,
  dropOf,
  liveRowsOf,
  pageChoicesOf,
  type PageRead,
  type PagesRead,
  type PageWriter,
  refusalText,
  slugFor,
  stepOf,
} from "../model";
import { type PageReader, PageReaderProvider } from "../model";

import { HistoryDrawer } from "./history";
import { ProjectHome } from "./home";

const PROJECT = "project_01";
const NOW = Date.parse("2026-12-05T10:20:00.000Z");
const AT = "2026-12-05T10:00:00.000Z";
const REBUILT = "2026-12-05T10:15:00.000Z";
const AGENT = {
  agent: "Triage",
  principal: { id: "actor_local_user", kind: "person" },
  sessionId: "session_keeper",
} as const;
const PERSON = {
  principal: { id: "actor_local_user", kind: "person" },
} as const;

const HOME: Page = {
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

const GOALS = {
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

const READY: PageRead & { readonly status: "ready" } = {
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

const STALE: PageRead = {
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

const summaryOf = ({ blocks: _blocks, ...page }: Page): ProjectPageSummary =>
  page;
const pageNamed = (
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

const READ_ONLY: PageWriter = {
  offered: false,
  reset: vi.fn(),
  run: vi.fn(),
  state: { status: "idle" },
};

const readerOf = (
  read: PageRead,
  { pages = WITH_BOARD, writer = READ_ONLY }: Omit<Shown, "open"> = {},
): PageReader => ({
  useHistory: () => ({ status: "loading" }),
  useNow: () => NOW,
  usePage: () => read,
  usePages: () => pages,
  useWriter: () => writer,
});

const homeOf = (openSlug?: string) => (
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
const markupOf = (
  read: PageRead,
  { open = "board", pages = WITH_BOARD, writer }: Shown = {},
) =>
  renderToStaticMarkup(
    <PageReaderProvider reader={readerOf(read, { pages, writer })}>
      {homeOf(open ?? undefined)}
    </PageReaderProvider>,
  );

describe("an open page", () => {
  it("says which revision shows, who last changed it and how long ago", () => {
    expect(markupOf(READY)).toMatch(
      /data-testid="page-updated">Revision 3, last changed by <span class="inline-block" data-author="session_keeper" title="session_keeper">Agent Triage<\/span> <time[^>]*dateTime="2026-12-05T10:15:00.000Z"[^>]*>5 min ago<\/time>/u,
    );
  });

  it("shows each block in its type's shape, and text as text", () => {
    const html = markupOf(READY);
    expect(html).toContain("Ship the page.\n&lt;b&gt;not markup&lt;/b&gt;");
    expect(html).toMatch(/data-tone="needs-you"[^]*Checks/u);
    expect(html).toContain('href="https://example.com/r"');
    expect(html).toMatch(/92 %[^]*measured 5 min ago/u);
  });

  it("lists the latest revisions newest first, with who made each, and offers older ones and Restore", () => {
    const html = renderToStaticMarkup(
      <PageReaderProvider reader={readerOf(READY)}>
        <HistoryDrawer
          id="history"
          now={NOW}
          onRestore={vi.fn()}
          view={READY.view}
        />
      </PageReaderProvider>,
    );
    expect(html).toContain('aria-label="History"');
    expect(html.indexOf('data-revision="3"')).toBeLessThan(
      html.indexOf('data-revision="2"'),
    );
    expect(html).toMatch(
      /Revision 2<\/span><span[^>]*> · <span class="inline-block">A person<\/span> · 20 min ago/u,
    );
    expect(html).toContain("Older revisions");
    expect(html).toContain('aria-label="Restore revision 2"');
    expect(html).not.toContain('aria-label="Restore revision 3"');
  });

  it("keeps the History folded under its button until the person opens it", () => {
    const html = markupOf(READY);
    expect(html).toMatch(/aria-expanded="false" aria-label="History"/u);
    expect(html).not.toContain("Revisions, newest first");
  });

  it("shows why there is no page, and offers a retry only where there is a Node to ask", () => {
    const failed = markupOf({
      retry: vi.fn(),
      status: "failed",
      text: "The Node did not answer.",
    });
    expect(failed).toContain("The Node did not answer.");
    expect(failed).toContain("Try again");
    expect(
      markupOf({ status: "failed", text: "Not connected." }),
    ).not.toContain("Try again");
  });
});

/** What every visual block in the test page shares. */
const KEPT = { keeper: "agent:triage", revision: "1" } as const;

const VISUAL: Page["blocks"] = [
  {
    ...KEPT,
    body: {
      text: "## Plan\n\n| Step | Owner |\n| --- | :-: |\n| Ship | `agent` |\n\n```html\n<script>alert(1)</script>\n```",
    },
    id: "blk_notes",
    purpose: "The plan.",
    type: "markdown",
  },
  {
    ...KEPT,
    body: { text: "Freeze on Friday.", tone: "danger" },
    id: "blk_freeze",
    purpose: "What the team must know.",
    type: "callout",
  },
  {
    ...KEPT,
    body: { items: [{ key: "Channel", value: "<i>canary</i>" }] },
    id: "blk_env",
    purpose: "Where it runs.",
    type: "kv",
  },
  {
    ...KEPT,
    body: {
      kind: "bar",
      labels: ["Mon", "Fri"],
      series: [
        { label: "p95", points: [5, 5, 5] },
        { label: "one", points: [-3] },
      ],
      summary: "CI time held at 5 minutes.",
      unit: "min",
    },
    id: "blk_trend",
    purpose: "How CI time moves.",
    type: "chart",
  },
  {
    ...KEPT,
    body: { measuredAt: REBUILT, sparkline: [9, 9], unit: "min", value: 9 },
    id: "blk_ci",
    purpose: "How long CI takes.",
    type: "metric",
  },
];

describe("an open page's visual blocks", () => {
  it("draws Markdown tables, callouts, pairs, charts and sparklines from data, never markup", () => {
    const html = markupOf({
      ...READY,
      view: { ...READY.view, page: { ...HOME, blocks: VISUAL } },
    });
    expect(html).toMatch(/<table[^]*<th[^>]*>[^]*Step[^]*<td[^>]*>[^]*Ship/u);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toMatch(
      /role="note"><span [^>]*data-tone="broken"[^]*?<\/span><p/u,
    );
    expect(html).toMatch(
      /<dt[^>]*>Channel<\/dt><dd[^>]*>&lt;i&gt;canary&lt;\/i&gt;<\/dd>/u,
    );
    expect(html).toContain('aria-label="CI time held at 5 minutes."');
    expect(html).toMatch(/-3–5 min/u);
    expect(html).not.toMatch(/NaN|Infinity/u);
    const chart = /role="img"[^]*?<\/svg>/u.exec(html)?.[0] ?? "";
    expect(chart.match(/<rect /gu)).toHaveLength(4);
    expect(html).toMatch(
      /9 min<\/span> <svg aria-hidden="true"[^]*?<polyline/u,
    );
  });
});

describe("an open page's author", () => {
  it("names a Session the frame lists by its title, opens its card, and keeps its id on hover", () => {
    const listed = PREVIEW_DATA.projects.flatMap(({ sessions }) => sessions)[0];
    if (listed === undefined) throw new Error("The sample lists no Session.");
    const read: PageRead = {
      ...READY,
      view: {
        ...READY.view,
        page: { ...HOME, updatedBy: { ...AGENT, sessionId: listed.id } },
      },
    };
    const html = renderToStaticMarkup(
      <PreviewStoreProvider
        store={{
          data: PREVIEW_DATA,
          drafts: { read: () => "", write: vi.fn() },
          openLauncher: vi.fn(),
          panelOpen: true,
          send: vi.fn(),
          togglePanel: vi.fn(),
        }}
      >
        <PageReaderProvider reader={readerOf(read)}>
          {homeOf("board")}
        </PageReaderProvider>
      </PreviewStoreProvider>,
    );
    const updated = /data-testid="page-updated">([^]*?)<time/u.exec(html)?.[1];
    expect(updated).toContain(`title="${listed.id}"`);
    expect(updated).toContain(`data-session-card-trigger="${listed.id}"`);
    expect(updated).toContain(`>${listed.title}</div>`);
    expect(updated).not.toContain(">Agent Triage<");
  });
});

const chipsOf = (html: string) =>
  [...html.matchAll(/data-page-chip="([^"]+)"/gu)].map(([, slug]) => slug);

describe("the Home tab's page tabs", () => {
  it("gives each Project a Home of its own, so no form, Undo bar or new-page dot carries over to the next", () => {
    const home = { onOpenSlug: vi.fn(), projectId: "project_a" };
    expect(ProjectHome(home).key).toBe("project_a");
    expect(ProjectHome({ ...home, projectId: "project_b" }).key).toBe(
      "project_b",
    );
  });

  it("lists the Home first, then the other active pages in the Project's order, the Home open", () => {
    const html = markupOf(READY, {
      open: null,
      pages: {
        pages: [
          pageNamed("zeta", "Zeta board", { order: 1 }),
          pageNamed("old", "Old notes", { order: 3, state: "archived" }),
          summaryOf(HOME),
          pageNamed("alpha", "Alpha dashboard", { order: 2 }),
        ],
        status: "ready",
      },
    });
    expect(html).toContain('aria-label="Project pages"');
    expect(chipsOf(html)).toEqual(["home", "zeta", "alpha"]);
    expect(html).toMatch(/aria-current="page"[^>]*data-page-chip="home"/u);
    expect(html).not.toContain('role="tab"');
  });

  it("shows the Home's Sessions and goals in place of its Sessions and goals blocks, and its other blocks as read", () => {
    const html = markupOf(READY, { open: null });
    expect(html).toMatch(/data-block="blk_sessions"[^]*Sessions list/u);
    expect(html).toMatch(/data-block="blk_goals"[^]*Goals line/u);
    expect(html).not.toContain("Not shown: You may not read this.");
    expect(html).toContain("Ship the page.");
  });

  it("still lists the Home's Sessions and goals when its page cannot be read, and says why", () => {
    const html = markupOf(
      { retry: vi.fn(), status: "failed", text: "The Node did not answer." },
      { open: null },
    );
    expect(html).toContain("The Node did not answer.");
    expect(html).toContain("Sessions list");
    expect(html).toContain("Goals line");
  });
});

describe("the Home tab's open page", () => {
  it("opens the page the address names, and the Home for a slug no active page has", () => {
    expect(markupOf(READY)).toMatch(
      /aria-current="page"[^>]*data-page-chip="board"/u,
    );
    expect(markupOf(READY, { open: "gone" })).toMatch(
      /aria-current="page"[^>]*data-page-chip="home"/u,
    );
  });

  it("offers New page and the page actions only where there is a Node to change them", () => {
    const writable: PageWriter = { ...READ_ONLY, offered: true };
    const html = markupOf(READY, { writer: writable });
    expect(html).toContain('aria-label="New page"');
    expect(html).toContain('aria-label="Page actions for Home"');
    expect(html).toContain('draggable="true"');
    const plain = markupOf(READY);
    expect(plain).not.toContain('aria-label="New page"');
    expect(plain).not.toContain("Page actions");
    expect(plain).not.toContain('draggable="true"');
  });

  it("says why a change was refused, in the Node's words", () => {
    const refused: PageWriter = {
      ...READ_ONLY,
      offered: true,
      state: { status: "failed", text: "The Home Page stays first." },
    };
    expect(markupOf(READY, { writer: refused })).toContain(
      "The Home Page stays first.",
    );
  });

  it("shows no tabs while the list loads, and says why there is no list while still showing the Home", () => {
    expect(
      markupOf(READY, { open: null, pages: { status: "loading" } }),
    ).not.toContain('aria-label="Project pages"');
    const html = markupOf(READY, {
      open: null,
      pages: {
        retry: vi.fn(),
        status: "failed",
        text: "The Node did not answer.",
      },
    });
    expect(html).toContain(
      "Maia could not list the Project&#x27;s pages. The Node did not answer.",
    );
    expect(html).toContain("Try again");
    expect(html).toContain('data-testid="page-updated"');
  });
});

describe("the page tabs' order and moves", () => {
  const PAGES = [
    summaryOf(HOME),
    pageNamed("a", "Alpha", { order: 1 }),
    pageNamed("b", "Beta", { order: 2 }),
    pageNamed("gone", "Gone", { order: 3, state: "archived" }),
  ];

  it("keeps the Home first and the others in the Project's order; archived pages apart", () => {
    expect(pageChoicesOf([...PAGES].reverse()).map(({ slug }) => slug)).toEqual(
      ["home", "a", "b"],
    );
    expect(archivedPagesOf(PAGES).map(({ slug }) => slug)).toEqual(["gone"]);
  });

  it("moves a page one step left or right, never left of the Home and never the Home", () => {
    const tabs = pageChoicesOf(PAGES);
    expect(stepOf(tabs, "page_b", "left")).toEqual({ before: "page_a" });
    expect(stepOf(tabs, "page_a", "right")).toEqual({ after: "page_b" });
    expect(stepOf(tabs, "page_a", "left")).toBeUndefined();
    expect(stepOf(tabs, "page_b", "right")).toBeUndefined();
    expect(stepOf(tabs, PROJECT, "right")).toBeUndefined();
  });

  it("drops a page before a tab it came from the right of, after one it came from the left of, and right after the Home", () => {
    const tabs = pageChoicesOf(PAGES);
    expect(dropOf(tabs, "page_b", "page_a")).toEqual({ before: "page_a" });
    expect(dropOf(tabs, "page_a", "page_b")).toEqual({ after: "page_b" });
    expect(dropOf(tabs, "page_b", PROJECT)).toEqual({ after: PROJECT });
    expect(dropOf(tabs, PROJECT, "page_b")).toBeUndefined();
    expect(dropOf(tabs, "page_a", "page_a")).toBeUndefined();
  });

  it("derives a new page's slug from its title, unique among the Project's pages", () => {
    expect(slugFor("Release board", [])).toBe("release-board");
    expect(slugFor("  Résumé & notes!  ", [])).toBe("resume-notes");
    expect(slugFor("Release", ["release", "release-2"])).toBe("release-3");
    expect(slugFor("???", [])).toBe("page");
    expect(slugFor("x".repeat(80), []).length).toBeLessThanOrEqual(48);
  });
});

describe("an open page's live and metric blocks", () => {
  it("shows a live block's rows as the Node read them, a table for the table view, and nothing made up for an empty read", () => {
    const html = markupOf(READY);
    expect(html).toMatch(
      /data-block="blk_goals"[^]*<li[^>]*>[^]*Ship the live blocks\.[^]*active · 1\/2 done[^]*<\/li>/u,
    );
    expect(html).toMatch(/data-block="blk_goal_table"[^]*Nothing here yet\./u);
    expect(markupOf(STALE)).toMatch(
      /data-block="blk_goal_table"[^]*<table[^]*<td[^>]*>Ship the live blocks\.<\/td>/u,
    );
  });

  it("shows a live block's first five rows and counts the rest", () => {
    const many = Array.from({ length: 7 }, (_, index) => ({
      ...GOALS.items[0],
      sessionId: `session_${String(index)}`,
      text: `Goal ${String(index)}.`,
    }));
    const html = markupOf({
      ...READY,
      view: {
        ...READY.view,
        live: {
          ...READY.view.live,
          blk_goals: { result: { ...GOALS, items: many } },
        },
      },
    });
    expect(html).toContain("Goal 4.");
    expect(html).not.toContain("Goal 5.");
    expect(html).toMatch(/<button[^>]*>Show all 7<\/button>/u);
    expect(html).not.toContain("more</p>");
  });

  it("says why the Node refused a live block, and marks a metric past its freshness stale", () => {
    const html = markupOf(READY);
    expect(html).toContain(
      'data-refused="role_denied">Not shown: You may not read this.</p>',
    );
    expect(html).not.toContain("Stale");
    expect(markupOf(STALE)).toMatch(
      /data-block="blk_coverage"[^]*92 %[^]*Stale[^]*data-block="blk_goals"/u,
    );
  });
});

/** One Inbox item of each shape a Page's Inbox block names. */
const INBOX_ITEM = {
  createdAt: AT,
  principalId: "person_owner",
  revision: "1",
  schemaVersion: INBOX_SCHEMA_VERSION,
  state: "open",
  updatedAt: AT,
} as const;

const INBOX_ITEMS = [
  {
    ...INBOX_ITEM,
    itemId: "inbox_1",
    kind: "finished_session",
    sessionId: "session_listed",
  },
  {
    ...INBOX_ITEM,
    itemId: "inbox_2",
    kind: "finished_session",
    sessionId: "session_gone",
    snoozedUntil: AT,
    state: "snoozed",
  },
  {
    ...INBOX_ITEM,
    itemId: "inbox_3",
    kind: "must_read",
    sessionId: "session_listed",
    title: "Release notes",
  },
  {
    ...INBOX_ITEM,
    itemId: "inbox_4",
    kind: "secret_request",
    secretName: "DEPLOY_KEY",
    sessionId: "session_gone",
  },
  {
    ...INBOX_ITEM,
    botName: "Triage bot",
    itemId: "inbox_5",
    kind: "confirmation",
  },
] as const;

describe("a Page's Inbox block", () => {
  it("names each Inbox item by who it comes from and what it asks, never by its raw kind", () => {
    const titles = new Map([["session_listed", "Fix the sync retry"]]);
    const rows = liveRowsOf(
      { items: INBOX_ITEMS, method: "inbox.list" },
      (id) => titles.get(id),
    );
    expect(rows).toEqual([
      { key: "inbox_1", label: "Fix the sync retry finished", state: "Open" },
      { key: "inbox_2", label: "A Session finished", state: "Snoozed" },
      {
        key: "inbox_3",
        label: "Fix the sync retry wants you to read: Release notes",
        state: "Open",
      },
      {
        key: "inbox_4",
        label: "A Session asks for the secret DEPLOY_KEY",
        state: "Open",
      },
      {
        key: "inbox_5",
        label: "Triage bot wants you to confirm a change",
        state: "Open",
      },
    ]);
    expect(rows.map(({ label }) => label).join(" ")).not.toMatch(
      /finished_session|must_read|secret_request|confirmation/u,
    );
  });
});

describe("the Page words", () => {
  it("reads every bound read's rows in the same three columns", () => {
    expect(liveRowsOf(GOALS)).toEqual([
      {
        detail: "1/2 done",
        key: "session_keeper",
        label: "Ship the live blocks.",
        state: "active",
      },
    ]);
    expect(
      liveRowsOf({
        items: [],
        method: "routine.list",
      }),
    ).toEqual([]);
    expect(refusalText("frame_invalid")).toMatch(/another Project/u);
    expect(refusalText("internal_error")).toBe("Maia could not read it.");
    expect(refusalText("deadline_exceeded")).toMatch(/took too long/u);
    expect(refusalText("command_not_implemented")).toMatch(
      /not yet for a person/u,
    );
  });

  it("names the author by the name the Node gives, even for a Session the frame does not list", () => {
    expect(
      authorOf(
        { ...AGENT, name: "Release notes via routine Nightly digest" },
        "An older title the frame still lists",
      ),
    ).toBe("Release notes via routine Nightly digest");
    const read: PageRead = {
      ...READY,
      view: {
        ...READY.view,
        page: {
          ...HOME,
          updatedBy: { ...AGENT, name: "Release notes keeper" },
        },
      },
    };
    expect(markupOf(read)).toMatch(
      /last changed by <span class="inline-block" data-author="session_keeper" title="session_keeper">Release notes keeper<\/span>/u,
    );
  });

  it("names a known Session by its title, else its Agent, else the Node or a person, never by its id", () => {
    expect(authorOf(AGENT, "Rebuild the dashboard")).toBe(
      "Rebuild the dashboard",
    );
    expect(authorOf(AGENT)).toBe("Agent Triage");
    expect(
      authorOf({ principal: PERSON.principal, sessionId: "session_x" }),
    ).toBe("A Session");
    expect(authorOf(PERSON, "A title without a Session")).toBe("A person");
    expect(authorOf({ principal: { id: "node", kind: "node" } })).toBe("Maia");
    expect(authorOf(PERSON)).toBe("A person");
  });

  it("says how long ago in minutes, hours or days, and nothing without a clock", () => {
    expect(agoOf(REBUILT, NOW)).toBe("5 min ago");
    expect(agoOf("2026-12-05T10:19:30.000Z", NOW)).toBe("under a minute ago");
    expect(agoOf("2026-12-05T07:20:00.000Z", NOW)).toBe("3 h ago");
    expect(agoOf("2026-12-01T10:20:00.000Z", NOW)).toBe("4 d ago");
    expect(agoOf(REBUILT)).toBe("");
    expect(agoOf("not a time", NOW)).toBe("");
  });
});
