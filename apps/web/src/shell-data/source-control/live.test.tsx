import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SourceControlLive } from "./live";

describe("Settings › Source control & issues over the page's connection", () => {
  // Settings renders a section outside the frame's own connection: one that reads without its own fails the whole section.
  it("renders outside the frame's connection as a loading line until the page connects", () => {
    const markup = renderToStaticMarkup(<SourceControlLive />);
    expect(markup).toContain("Reading the source-control providers");
    expect(markup).not.toContain("Check again");
  });
});
