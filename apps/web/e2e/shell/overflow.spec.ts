import { expect, type Page, test } from "@playwright/test";

import { idOf, type Seeded } from "../seed/seed.ts";

import { expectLayoutHolds } from "./layout/layout.ts";
import {
  expectNoSeriousViolations,
  expectQuiet,
  expectReadable,
  inProject,
  isMobile,
  openIn,
  openQuestion,
  projectUrl,
  seededOf,
  shotOf,
  THEMES,
  urlOf,
  watchPage,
  whenHydrated,
} from "./layout/shell.ts";

/**
 * Every page of the shell with the seed's data, at each viewport of the run:
 * nothing spills or scrolls sideways, cut-off text keeps its full value, no
 * console error or failed Node operation, and no serious axe violation in
 * either theme. The Load Project's pages carry the longest names the Node
 * takes and more rows than one page holds.
 */
/** One id of what the seed made. */
const seededId = async (pick: (seeded: Seeded) => string) =>
  pick(await seededOf());

/**
 * The badges that count what waits, by kind: the "need you" count of a
 * Project or Workspace, the rail's Inbox count and the bell's. The rail is
 * a drawer below 768 px, so its Inbox count shows on the wider viewports
 * alone.
 */
const COUNTS = ["needs-you", "inbox", "bell"] as const;
const countsShownOn = (page: Page) =>
  isMobile(page) ? COUNTS.filter((kind) => kind !== "inbox") : COUNTS;

type Route = { readonly name: string; readonly url: () => Promise<string> };

const ROUTES: readonly Route[] = [
  { name: "workspace", url: async () => inProject("web") },
  { name: "project", url: async () => projectUrl("web") },
  {
    name: "session-transcript",
    url: async () => projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
  },
  {
    name: "session-question",
    url: async () => {
      await openQuestion();
      return projectUrl("docs", `/s/${idOf(await seededOf(), "question")}`);
    },
  },
  {
    name: "session-failed",
    url: async () =>
      projectUrl("web", `/s/${idOf(await seededOf(), "broken")}`),
  },
  {
    name: "session-record",
    url: async () =>
      projectUrl("web", `/s/${idOf(await seededOf(), "shipped")}`),
  },
  { name: "session-new", url: async () => projectUrl("web", "/s/new") },
  { name: "workspace-new", url: async () => inProject("web", "/new") },
  { name: "goals", url: async () => inProject("web", "/tasks") },
  {
    name: "goal",
    url: async () =>
      inProject(
        "web",
        `/tasks/${await seededId(({ goals }) => goals.started)}`,
      ),
  },
  { name: "agents", url: async () => inProject("web", "/agents") },
  {
    name: "agent",
    url: async () =>
      inProject(
        "web",
        `/agents/${await seededId(({ agents }) => agents.reviewer)}`,
      ),
  },
  {
    name: "agent-settings",
    url: async () =>
      inProject(
        "web",
        `/agents/${await seededId(({ agents }) => agents.reviewer)}/settings`,
      ),
  },
  { name: "routines", url: async () => inProject("web", "/routines") },
  {
    name: "routine",
    url: async () =>
      inProject(
        "web",
        `/routines/${await seededId(({ routines }) => routines.triage)}`,
      ),
  },
  { name: "inbox", url: async () => inProject("web", "/inbox") },
  { name: "settings", url: async () => urlOf("/settings") },
  { name: "onboarding", url: async () => urlOf("/onboarding") },
  { name: "load-project", url: async () => projectUrl("load") },
  { name: "load-goals", url: async () => inProject("load", "/tasks") },
  { name: "load-agents", url: async () => inProject("load", "/agents") },
  { name: "load-routines", url: async () => inProject("load", "/routines") },
  {
    name: "empty-workspace",
    url: async () => {
      const { containers } = await seededOf();
      return urlOf(`/w/${containers.long}`);
    },
  },
];

/** The frame's main region has drawn the page: not a skeleton, not the sign-in prompt. */
const settled = async (page: Page) => {
  await whenHydrated(page);
  await expect(page.getByTestId("sign-in-prompt")).toHaveCount(0);
  await expect(page.getByTestId("centre-skeleton")).toHaveCount(0, {
    timeout: 20_000,
  });
};

test.describe(
  "every page keeps its layout at this viewport",
  { tag: "@flow:layout-every-page" },
  () => {
    ROUTES.map(({ name, url }) => {
      test(`${name}: nothing overflows, nothing fails`, async ({ page }) => {
        const watched = watchPage(page);
        await openIn(page, await url());
        await settled(page);
        await shotOf(page, `layout-${name}`, "light");
        await expectLayoutHolds(page);
        expectQuiet(watched);
      });
    });
  },
);

test.describe(
  "every page in both themes",
  { tag: "@flow:layout-every-page" },
  () => {
    test.skip(
      ({ viewport }) =>
        (viewport?.width ?? 0) >= 768 && (viewport?.width ?? 0) < 1100,
      "Colours and roles do not change in the tablet band; its layout checks run above.",
    );
    THEMES.map((theme) => {
      test(`the counts of what waits read in ${theme}`, async ({ page }) => {
        await openQuestion();
        await openIn(page, await inProject("docs"), { theme });
        // One axe run at a time: axe does not run twice at once on a page.
        await countsShownOn(page).reduce(async (before, kind) => {
          await before;
          const selector = `[data-count="${kind}"]`;
          await expect(
            page.locator(`${selector}:visible`).first(),
            `the ${kind} count shows`,
          ).toBeVisible();
          await expectReadable(page, selector);
        }, Promise.resolve());
      });
    });
    THEMES.map((theme) => {
      ROUTES.map(({ name, url }) => {
        test(`${name} in ${theme}: no serious axe violation`, async ({
          page,
        }) => {
          await openIn(page, await url(), { theme });
          await settled(page);
          await expectNoSeriousViolations(page);
        });
      });
    });
  },
);
