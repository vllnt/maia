import type { ProjectPage as Page } from "@maiaos/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { PreviewStoreProvider } from "../../frame";
import { PREVIEW_DATA } from "../../testing/workspace";
import { type PageRead, PageReaderProvider } from "../model";

import { HistoryDrawer } from "./history";
import {
  AGENT,
  GOALS,
  HOME,
  homeOf,
  markupOf,
  NOW,
  readerOf,
  READY,
  REBUILT,
  STALE,
} from "./testing/home-page";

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
