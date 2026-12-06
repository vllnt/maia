import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SessionCard } from "./card";
import { SessionCardView } from "./session-card";

const FULL: SessionCard = {
  activity: "19m ago",
  harness: "Pi",
  model: "model-large",
  node: "This machine",
  project: "Web",
  pullRequests: [
    {
      number: 12,
      repository: "acme/shop",
      state: "open",
      title: "Keep the sync from dropping rows",
      url: "https://example.test/acme/shop/pull/12",
    },
    {
      number: 13,
      repository: "acme/shop",
      state: "draft",
      title: "Try a second index",
      url: "https://example.test/acme/shop/pull/13",
    },
    {
      number: 9,
      repository: "acme/shop",
      state: "merged",
      url: "https://example.test/acme/shop/pull/9",
    },
    {
      number: 8,
      repository: "acme/shop",
      state: "closed",
      url: "https://example.test/acme/shop/pull/8",
    },
    {
      number: 7,
      repository: "acme/shop",
      url: "https://example.test/acme/shop/pull/7",
    },
  ],
  status: "Working",
  title: "Fix the sync",
};

const markup = (card: SessionCard) =>
  renderToStaticMarkup(<SessionCardView card={card} />);

describe("the Session card", () => {
  it("shows the title and status, then each fact under its name", () => {
    const html = markup(FULL);
    expect(html).toContain("Fix the sync");
    expect(html).toContain(">Working<");
    (
      [
        ["Project", "Web"],
        ["Node", "This machine"],
        ["Harness", "Pi"],
        ["Model", "model-large"],
        ["Active", "19m ago"],
      ] as const
    ).forEach(([label, value]) => {
      expect(html).toMatch(
        new RegExp(`<dt[^>]*>${label}</dt><dd[^>]*>${value}</dd>`, "u"),
      );
    });
  });

  it("lists each pull request with its state, number and title, under a line", () => {
    const html = markup(FULL);
    expect(html).toContain("<hr");
    expect(html).toContain('aria-label="Pull requests"');
    ["Open", "Draft", "Merged", "Closed"].forEach((state) => {
      expect(html).toContain(`aria-label="${state}"`);
    });
    expect(html).toContain("#12");
    expect(html).toContain("Keep the sync from dropping rows");
    expect(html).toContain('href="https://example.test/acme/shop/pull/7"');
    expect(html.match(/role="img"/gu)).toHaveLength(4);
  });

  it("leaves out each fact it lacks and the line with no pull request", () => {
    const html = markup({
      pullRequests: [],
      status: "Ready",
      title: "Fix the sync",
    });
    ["Project", "Node", "Harness", "Model", "Active"].forEach((label) => {
      expect(html).not.toContain(`>${label}<`);
    });
    expect(html).not.toContain("<hr");
    expect(html).not.toContain("Pull requests");
  });
});
