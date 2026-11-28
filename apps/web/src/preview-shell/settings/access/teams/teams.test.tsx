import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ACCESS_RECORDS } from "../../../testing/settings-access";

import { TeamsSection } from "./list";

describe("the Teams section", () => {
  const html = renderToStaticMarkup(<TeamsSection records={ACCESS_RECORDS} />);

  it("sums up the teams", () => {
    expect(html).not.toContain("Sample data");
    expect(html).toContain("3 teams, 7 members");
  });

  it("shows each team with its members and a Remove button on each", () => {
    expect(html).toContain("Mobile");
    expect(html).toContain("Finance");
    expect(html).toContain('aria-label="Remove Sam Okafor from Mobile"');
  });

  it("shows an empty team as No members, with a way to add", () => {
    expect(html).toContain("No members.");
    expect(html).toContain('aria-label="Add to Support"');
  });

  it("keeps the create dialog closed until asked", () => {
    expect(html).toContain("Create team");
    expect(html).not.toContain("Create a team");
  });
});
