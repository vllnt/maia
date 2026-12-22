import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { UnavailableSteps } from "./steps.js";

describe("the steps this panel cannot run", () => {
  const html = renderToStaticMarkup(<UnavailableSteps />);

  it("names what a sync needs, and why a browser cannot do it", () => {
    expect(html).toContain("Sync a new set");
    expect(html).toContain("skills.sync.preview with an apply change");
    expect(html).toContain("a browser cannot read a Git commit");
    expect(html).toContain("CLI projection of skills sync");
  });

  it("names what attaching a skill to an Agent needs", () => {
    expect(html).toContain("Attach a skill to an Agent");
    expect(html).toContain("a skills list on the Agent spec (SKL-1e)");
  });

  it("offers no control for either step", () => {
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<input");
  });
});
