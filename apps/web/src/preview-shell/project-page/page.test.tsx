import type { ProjectPage as Page } from "@maiaos/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { actorText, agoOf, type PageRead } from "./model";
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
      body: { measuredAt: REBUILT, unit: "%", value: 92 },
      id: "blk_coverage",
      keeper: "agent:triage",
      purpose: "Test coverage.",
      revision: "1",
      type: "metric",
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

const READY: PageRead = {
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
    olderRevisions: true,
    page: HOME,
  },
};

const markupOf = (read: PageRead) =>
  renderToStaticMarkup(
    <PageReaderProvider reader={{ useNow: () => NOW, usePage: () => read }}>
      <ProjectPage projectId={PROJECT} />
    </PageReaderProvider>,
  );

describe("the Page tab", () => {
  it("says which revision shows, who last changed it and how long ago", () => {
    expect(markupOf(READY)).toMatch(
      /data-testid="page-updated">Revision 3, last changed by Agent Triage <time[^>]*dateTime="2026-12-05T10:15:00.000Z"[^>]*>5 min ago<\/time>/u,
    );
  });

  it("shows each block in its type's shape, and text as text", () => {
    const html = markupOf(READY);
    expect(html).toContain("Ship the page.\n&lt;b&gt;not markup&lt;/b&gt;");
    expect(html).toMatch(/data-tone="needs-you"[^]*Checks/u);
    expect(html).toContain('href="https://example.com/r"');
    expect(html).toMatch(/92 %[^]*measured 5 min ago/u);
    expect(html).toContain(
      "Live from session.list: the app does not show live blocks yet.",
    );
  });

  it("lists the latest revisions newest first, with who made each, and says when there are older ones", () => {
    const html = markupOf(READY);
    expect(html).toMatch(/History<span[^>]*>2\+<\/span>/u);
    expect(html.indexOf('data-revision="3"')).toBeLessThan(
      html.indexOf('data-revision="2"'),
    );
    expect(html).toMatch(
      /Revision 2<\/span><span[^>]*> · A person · 20 min ago/u,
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

describe("the Page words", () => {
  it("names an Agent first, then a Session, the Node or a person", () => {
    expect(actorText(AGENT)).toBe("Agent Triage");
    expect(
      actorText({ principal: PERSON.principal, sessionId: "session_x" }),
    ).toBe("Session session_x");
    expect(actorText({ principal: { id: "node", kind: "node" } })).toBe("Maia");
    expect(actorText(PERSON)).toBe("A person");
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
