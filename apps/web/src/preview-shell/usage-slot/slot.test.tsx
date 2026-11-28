import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type UsageLevel, UsageOf, UsageViewProvider } from ".";

const named = (level: UsageLevel) => <p>{level.kind}</p>;

describe("the usage slot", () => {
  it("renders the provider's view for the level", () => {
    expect(
      renderToStaticMarkup(
        <UsageViewProvider view={named}>
          <UsageOf level={{ kind: "project", projectId: "project_one" }} />
        </UsageViewProvider>,
      ),
    ).toBe("<p>project</p>");
  });

  it("shows nothing outside a provider", () => {
    expect(
      renderToStaticMarkup(
        <UsageOf level={{ kind: "workspace", workspaceId: "workspace_one" }} />,
      ),
    ).toBe("");
  });
});
