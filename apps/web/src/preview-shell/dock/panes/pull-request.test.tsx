import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PullRequestPane } from "./pull-request";
import { webLinkOf } from "./summary";

import type { PullRequestView } from "..";

const view = (url: string): PullRequestView => ({
  base: "main",
  branch: "fix",
  checks: [],
  headSha: "a".repeat(40),
  mergeable: "mergeable",
  number: 1,
  repository: "example/app",
  reviews: [],
  state: "open",
  title: "Fix",
  url,
});

describe("a pull request's link out", () => {
  it.each([
    "https://code.example/example/app/pull/1",
    "http://localhost:8080/pr/1",
  ])("keeps the web address %s", (url) => {
    expect(webLinkOf(url)).toBe(url);
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<p>x</p>",
    "vbscript:msgbox",
    "/relative/pr/1",
    "",
  ])("gives no link for %j", (url) => {
    expect(webLinkOf(url)).toBeUndefined();
  });

  it("opens the pull request when the Node gave a web address", () => {
    expect(
      renderToStaticMarkup(
        <PullRequestPane view={view("https://code.example/a/b/pull/1")} />,
      ),
    ).toContain('href="https://code.example/a/b/pull/1"');
  });

  it("shows no link when the address runs a script", () => {
    const markup = renderToStaticMarkup(
      <PullRequestPane view={view("javascript:alert(1)")} />,
    );
    expect(markup).not.toContain("javascript:");
    expect(markup).not.toContain("Open pull request");
  });
});
