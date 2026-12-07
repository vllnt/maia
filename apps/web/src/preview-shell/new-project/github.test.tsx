import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GithubRepositories } from "./github";
import {
  type Found,
  type GithubList,
  ProjectAddProvider,
  type ProjectFind,
} from "./slot";

const noop = () => {
  // A press the markup test never makes.
};

const FOUND: Found = {
  limited: false,
  repositories: [
    {
      name: "app",
      path: "/srv/code/app",
      remote: { host: "github.com", repository: "example-org/app" },
    },
  ],
  status: "ready",
};

const find: ProjectFind = { addMany: noop, found: FOUND };

/** The section's markup over a GitHub list that stays as given. */
const markupOf = (list: GithubList) =>
  renderToStaticMarkup(
    <ProjectAddProvider github={() => ({ list, query: "app", search: noop })}>
      <GithubRepositories find={find} onAdded={noop} />
    </ProjectAddProvider>,
  );

describe("the GitHub repositories of the New Project sheet", () => {
  it("adds a repository whose checkout the Node found, and names the others as not on this machine", () => {
    const markup = markupOf({
      limited: true,
      repositories: [
        {
          host: "github.com",
          name: "example-org/app",
          private: true,
          pushedAt: "2026-12-04T09:00:00Z",
        },
        {
          description: "The public site.",
          host: "github.com",
          name: "example-org/site",
          private: false,
        },
      ],
      status: "ready",
    });
    expect(markup).toContain("Search GitHub repositories");
    expect(markup).toContain('aria-label="Add example-org/app"');
    expect(markup).toContain("/srv/code/app");
    expect(markup).toContain("The public site.");
    expect(markup).toContain("Not on this machine");
    expect(markup).not.toContain('aria-label="Add example-org/site"');
    expect(markup).toContain("More repositories match");
  });

  it("says why there is no list in one line, with the fix in Settings where the person makes it", () => {
    const signedOut = markupOf({ state: "signed_out", status: "blocked" });
    expect(signedOut).toContain("signed out");
    expect(signedOut).toContain("/settings/source-control");
    const limited = markupOf({ state: "rate_limited", status: "blocked" });
    expect(limited).toContain("Try again in a minute");
    expect(limited).not.toContain("/settings/source-control");
  });

  it("shows the ask while it waits, no match when none, and nothing where the page cannot ask", () => {
    expect(markupOf({ status: "loading" })).toContain("Asking GitHub");
    expect(
      markupOf({ limited: false, repositories: [], status: "ready" }),
    ).toContain("No repository matched.");
    expect(markupOf({ status: "none" })).toBe("");
  });
});
