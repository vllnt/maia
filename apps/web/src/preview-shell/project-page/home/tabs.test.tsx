import { describe, expect, it, vi } from "vitest";

import {
  archivedPagesOf,
  dropOf,
  pageChoicesOf,
  type PageWriter,
  slugFor,
  stepOf,
} from "../model";

import { ProjectHome } from "./home";
import {
  HOME,
  markupOf,
  pageNamed,
  PROJECT,
  READ_ONLY,
  READY,
  summaryOf,
} from "./testing/home-page";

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
