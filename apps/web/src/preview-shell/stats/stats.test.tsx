import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { figureText, shareText, tokensText } from "./format";
import type { StatsView } from "./model";
import { StatsPanel } from "./panel";
import { StatsEmpty } from "./states";

const VIEW: StatsView = {
  breakdowns: [
    {
      columns: ["Steps"],
      empty: "No tool step.",
      id: "tools",
      keyLabel: "Tool",
      lines: [{ cells: ["3"], key: "command", name: "command", share: 0.75 }],
      title: "Tool steps",
    },
    {
      columns: ["Turns"],
      empty: "No turn ran in this window.",
      id: "turns",
      keyLabel: "Turn",
      lines: [],
      title: "Turns",
    },
  ],
  days: {
    bars: [
      {
        date: "2026-11-22",
        label: "22 Nov",
        readout: "0 tokens · 0 turns",
        value: 0,
      },
      {
        date: "2026-11-23",
        label: "23 Nov",
        readout: "1,200 tokens · 2 turns",
        value: 1200,
      },
    ],
    caption: "Tokens per UTC day.",
    title: "Tokens per day",
  },
  floor: "At least these figures.",
  source: "From the Node's turn events.",
  tiles: [{ detail: "2 turns reported", label: "Tokens", value: "1,200" }],
};

const render = (view: StatsView) =>
  renderToStaticMarkup(
    <StatsPanel
      onWindow={() => null}
      view={view}
      window="7d"
      windows={[{ id: "7d", label: "7 days" }]}
    />,
  );

describe("the usage panel", () => {
  const html = render(VIEW);

  it("shows the window, the tiles, the floor note and the source", () => {
    expect(html).toContain('aria-label="Window"');
    expect(html).toContain("1,200");
    expect(html).toContain("At least these figures.");
    expect(html).toContain("From the Node&#x27;s turn events.");
  });

  it("reads out the busiest day and keeps every day in a table", () => {
    expect(html).toContain("23 Nov: 1,200 tokens · 2 turns");
    expect(html).toContain('<th scope="row">22 Nov</th>');
  });

  it("shows a breakdown's lines with their share, and an empty one's sentence", () => {
    expect(html).toContain("75%");
    expect(html).toContain("No turn ran in this window.");
  });

  it("leaves out the chart and the floor note when the view has none", () => {
    const { days: _days, floor: _floor, ...bare } = VIEW;
    const plain = render(bare);
    expect(plain).not.toContain("Tokens per day");
    expect(plain).not.toContain("At least these figures.");
  });
});

describe("the usage empty state", () => {
  it("names what is missing in plain words", () => {
    const html = renderToStaticMarkup(
      <StatsEmpty
        gap={{
          body: "The Node gives no total.",
          title: "No usage total yet",
        }}
      />,
    );
    expect(html).toContain("No usage total yet");
    expect(html).toContain("The Node gives no total.");
  });
});

describe("usage figures as text", () => {
  it("writes counts in full under 10,000 and compact above", () => {
    expect([
      figureText(0),
      figureText(9999),
      figureText(12_904),
      figureText(4_200_000),
    ]).toEqual(["0", "9,999", "12.9K", "4.2M"]);
  });

  it("writes tokens with their unit and shares as whole percents", () => {
    expect([tokensText(1), tokensText(3412)]).toEqual([
      "1 token",
      "3,412 tokens",
    ]);
    expect([shareText(0), shareText(0.004), shareText(0.456)]).toEqual([
      "0%",
      "<1%",
      "46%",
    ]);
  });
});
