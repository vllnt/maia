import { expect, test } from "@playwright/test";

import {
  expectNoHorizontalOverflow,
  expectQuiet,
  openIn,
  projectUrl,
  seededOf,
  shotOf,
  showPanel,
  THEMES,
  watchPage,
} from "../../layout/shell.ts";

import {
  archiveElsewhere,
  client,
  ownPage,
  panelOf,
  stampOf,
} from "./shared.ts";

/**
 * Adds a page with every visual block an agent writes: long Markdown with a
 * table and fenced HTML, a callout, pairs, a line chart, a bar chart whose
 * series are flat and single-point, and a metric with its sparkline. The
 * operator seeds it to test the drawing; the Node store test writes the same
 * blocks as a Session.
 */
const addVisualPage = async (projectId: string) => {
  const own = ownPage("Visual");
  const stamp = stampOf();
  const node = await client();
  const markdown = [
    "## Release checks",
    "",
    "Every check the release waits on, with who keeps it and where it stands; a long cell wraps inside its column rather than widening the panel past the window.",
    "",
    "| Check | Owner | State |",
    "| --- | :-: | --: |",
    "| `ci` | agent:release-manager | **green** after the retry that cleared the flaky browser suite |",
    "| docs | person | waiting |",
    "",
    "```html",
    "<script>flagged()</script>",
    "```",
  ].join("\n");
  const { page } = await node.createProjectPage(
    {
      blocks: [
        {
          body: { text: markdown },
          id: "blk_notes",
          purpose: "What the release waits on.",
          type: "markdown",
        },
        {
          body: {
            text: "Freeze on Friday at 18:00; land fixes before then.",
            title: "Release freeze",
            tone: "warn",
          },
          id: "blk_freeze",
          purpose: "What the team must know this week.",
          type: "callout",
        },
        {
          body: {
            items: [
              { key: "Channel", value: "canary" },
              { key: "Owner", value: "agent:release-manager" },
            ],
          },
          id: "blk_release",
          purpose: "Where the release runs and who keeps it.",
          type: "kv",
        },
        {
          body: {
            kind: "line",
            labels: ["Mon", "Tue", "Wed", "Thu", "Fri"],
            series: [
              { label: "p95", points: [14, 12, 11, 9, 9] },
              { label: "p50", points: [8, 7, 7, 6, 5] },
            ],
            summary: "CI time fell from 14 to 9 minutes this week.",
            unit: "min",
          },
          id: "blk_ci_trend",
          purpose: "How long CI takes, day by day.",
          type: "chart",
        },
        {
          body: {
            kind: "bar",
            series: [
              { label: "flat", points: [3, 3, 3] },
              { label: "single", points: [7] },
            ],
            summary: "Flat and single-point series.",
          },
          id: "blk_edges",
          purpose: "Edge cases a chart draws without breaking.",
          type: "chart",
        },
        {
          body: {
            measuredAt: new Date().toISOString(),
            sparkline: [14, 12, 11, 9, 9],
            unit: "min",
            value: 9,
          },
          id: "blk_ci",
          purpose: "How long CI takes now.",
          type: "metric",
        },
      ],
      commandId: `command_page_visual_${stamp}`,
      projectId,
      purpose: "Release health at a glance.",
      slug: own.slug,
      title: own.title,
    },
    { messageId: `request_page_visual_${stamp}` },
  );
  return { ...own, id: page.id };
};

test.describe(
  "a Project's Home with its pages",
  { tag: "@flow:project-page" },
  () => {
    THEMES.map((theme) => {
      test(`draws an agent's visual blocks from their data within the window, ${theme}`, async ({
        page,
      }) => {
        const watched = watchPage(page);
        const { projects } = await seededOf();
        const added = await addVisualPage(projects.web);
        await openIn(
          page,
          `${await projectUrl("web")}?panel=page&page=${added.slug}`,
          {
            theme,
          },
        );
        await showPanel(page);
        const panel = panelOf(page);
        await expect(
          panel.getByRole("heading", { name: added.title }),
        ).toBeVisible();

        const table = panel.getByRole("table").first();
        await expect(table.getByRole("columnheader")).toHaveText([
          "Check",
          "Owner",
          "State",
        ]);
        await expect(table.getByRole("row")).toHaveCount(3);
        await expect(
          panel.getByText("<script>", { exact: false }),
        ).toBeVisible();
        await expect(page.locator("script:has-text('flagged')")).toHaveCount(0);
        await expect(panel.getByRole("note")).toContainText("Freeze");
        await expect(panel.locator("dt").first()).toHaveText("Channel");
        const widths = await Promise.all(
          [
            "CI time fell from 14 to 9 minutes this week.",
            "Flat and single-point series.",
          ].map(async (summary) => {
            const chart = panel.getByRole("img", { name: summary });
            await expect(chart).toBeVisible();
            const box = await chart.boundingBox();
            return box?.width ?? 0;
          }),
        );
        expect(Math.min(...widths)).toBeGreaterThan(200);
        const coordinates = await panel
          .locator("svg polyline, svg rect")
          .evaluateAll((marks) =>
            marks.flatMap((mark) =>
              ["points", "x", "y", "height", "width"].map(
                (name) => mark.getAttribute(name) ?? "",
              ),
            ),
          );
        expect(coordinates.join(" ")).not.toMatch(/NaN|Infinity/u);
        await expect(
          panel.locator("[data-block='blk_ci'] svg[aria-hidden='true']"),
        ).toBeVisible();

        await expectNoHorizontalOverflow(page);
        const panelOverflow = await panel.evaluate(
          (node) => node.scrollWidth - node.clientWidth,
        );
        expect(panelOverflow, "panel overflow").toBeLessThanOrEqual(0);
        await shotOf(page, "page-visual-blocks", theme);
        expectQuiet(watched);
        await archiveElsewhere(projects.web, added.id);
      });
    });
  },
);
