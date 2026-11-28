import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SETTINGS_DATA } from "../../testing/settings";
import { MEMBERS } from "../../testing/settings-access";
import { USAGE } from "../../testing/settings-usage";

import { UsageSection } from "./list";

describe("the Usage section", () => {
  const html = renderToStaticMarkup(
    <UsageSection members={MEMBERS} now={SETTINGS_DATA.now} usage={USAGE} />,
  );

  it("says that a credit is not money", () => {
    expect(html).not.toContain("Sample data");
    expect(html).toContain("not money");
  });

  it("shows the limit meter with the figure beside it", () => {
    expect(html).toContain("Monthly limit");
    expect(html).toContain("of 2,000 credits");
    expect(html).toContain("Owners are told at 80%");
    expect(html).toContain("5 people and 5 Agents hold a seat.");
  });

  it("offers a range, Cost and Activity, four breakdowns and an export", () => {
    expect(html).toContain('aria-label="Range"');
    expect(html).toContain('aria-label="Measure"');
    expect(
      ["Person", "Agent", "Project", "Model"].every((label) =>
        html.includes(`>${label}<`),
      ),
    ).toBe(true);
    expect(html).toContain("Export CSV");
  });

  it("opens on people, with a total row", () => {
    expect(html).toContain("Alex Rivera");
    expect(html).toContain("Total");
    expect(html).not.toContain("Model A");
  });
});
