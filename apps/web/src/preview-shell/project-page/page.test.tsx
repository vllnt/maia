import type { ProjectPage as Page, ProjectPageSummary } from "@maiaos/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { PreviewStoreProvider } from "../frame";
import { PREVIEW_DATA } from "../testing/workspace";

import {
  agoOf,
  authorOf,
  liveRowsOf,
  pageChoicesOf,
  type PageRead,
  type PagesRead,
  refusalText,
} from "./model";
import { ProjectPage } from "./page";
import { PageReaderProvider } from "./slot";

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
    olderRevisions: true,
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
  state: ProjectPageSummary["state"] = "active",
): ProjectPageSummary => ({
  ...summaryOf(HOME),
  id: `page_${slug}`,
  slug,
  state,
  title,
});
const ONLY_HOME: PagesRead = { pages: [summaryOf(HOME)], status: "ready" };

const markupOf = (read: PageRead, pages: PagesRead = ONLY_HOME) =>
  renderToStaticMarkup(
    <PageReaderProvider
      reader={{ useNow: () => NOW, usePage: () => read, usePages: () => pages }}
    >
      <ProjectPage projectId={PROJECT} />
    </PageReaderProvider>,
  );

describe("the Page tab", () => {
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

  it("lists the latest revisions newest first, with who made each, and says when there are older ones", () => {
    const html = markupOf(READY);
    expect(html).toMatch(/History<span[^>]*>2\+<\/span>/u);
    expect(html.indexOf('data-revision="3"')).toBeLessThan(
      html.indexOf('data-revision="2"'),
    );
    expect(html).toMatch(
      /Revision 2<\/span><span[^>]*> · <span class="inline-block">A person<\/span> · 20 min ago/u,
    );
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

describe("the Page tab's author", () => {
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
          toggleSession: vi.fn(),
        }}
      >
        <PageReaderProvider
          reader={{
            useNow: () => NOW,
            usePage: () => read,
            usePages: () => ONLY_HOME,
          }}
        >
          <ProjectPage projectId={PROJECT} />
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

describe("the Page tab's page list", () => {
  it("lists the Home first, then the other active pages by title, the Home open", () => {
    const html = markupOf(READY, {
      pages: [
        pageNamed("zeta", "Zeta board"),
        pageNamed("old", "Old notes", "archived"),
        summaryOf(HOME),
        pageNamed("alpha", "Alpha dashboard"),
      ],
      status: "ready",
    });
    expect(html).toMatch(/aria-label="Pages"[^]*Pages<span[^>]*>3<\/span>/u);
    const titles = [...html.matchAll(/<button[^>]*><span[^>]*>([^<]+)</gu)].map(
      ([, title]) => title,
    );
    expect(titles).toEqual(["Home", "Alpha dashboard", "Zeta board"]);
    expect(html).toMatch(/aria-current="page"[^>]*><span[^>]*>Home</u);
    expect(html).not.toContain("Old notes");
  });

  it("shows no list for a Project with only its Home, or while the list loads", () => {
    expect(markupOf(READY)).not.toContain('aria-label="Pages"');
    expect(markupOf(READY, { status: "loading" })).not.toContain(
      'aria-label="Pages"',
    );
  });

  it("says why there is no list, offers a retry, and still shows the open page", () => {
    const html = markupOf(READY, {
      retry: vi.fn(),
      status: "failed",
      text: "The Node did not answer.",
    });
    expect(html).toContain(
      "Maia could not list the Project&#x27;s pages. The Node did not answer.",
    );
    expect(html).toContain("Try again");
    expect(html).toContain('data-testid="page-updated"');
  });

  it("orders pages by title alone after the Home, and keeps no archived page", () => {
    expect(
      pageChoicesOf([
        pageNamed("b", "Beta"),
        pageNamed("a", "Alpha"),
        summaryOf(HOME),
      ]).map(({ title }) => title),
    ).toEqual(["Home", "Alpha", "Beta"]);
    expect(pageChoicesOf([pageNamed("gone", "Gone", "archived")])).toEqual([]);
  });
});

describe("the Page tab's live and metric blocks", () => {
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
    expect(html).toContain("and 2 more");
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
