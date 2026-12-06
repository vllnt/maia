import type { SourceControlStatusResult } from "@maiaos/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SourceControlSection } from "./section";

const READY: SourceControlStatusResult = {
  method: "source-control.status",
  observedAt: "2026-12-05T13:00:00.000Z",
  providers: [
    {
      accounts: [
        {
          active: true,
          host: "github.com",
          login: "example-user",
          scopes: ["repo", "workflow"],
        },
      ],
      id: "github",
      label: "GitHub",
      state: "ready",
      support: "supported",
      tool: { command: "gh", version: "2.102.0" },
    },
  ],
};

const SIGNED_OUT: SourceControlStatusResult = {
  ...READY,
  providers: [
    {
      accounts: [],
      command: "gh auth login",
      id: "github",
      label: "GitHub",
      reason: "The gh CLI on this Node has no sign-in to github.com.",
      state: "signed_out",
      support: "supported",
      tool: { command: "gh", version: "2.102.0" },
    },
  ],
};

const noop = () => {
  // A press the markup test never makes.
};

const html = (result: SourceControlStatusResult) =>
  renderToStaticMarkup(
    <SourceControlSection
      read={{ onCheckAgain: noop, result, status: "ready" }}
    />,
  );

describe("Settings › Source control & issues", () => {
  it("shows GitHub signed in with its CLI, account and scopes", () => {
    const markup = html(READY);
    expect(markup).toContain("GitHub");
    expect(markup).toContain("Signed in");
    expect(markup).toContain("gh 2.102.0");
    expect(markup).toContain("example-user");
    expect(markup).toContain("repo, workflow");
    expect(markup).toContain("Check again");
    expect(markup).not.toContain("Run:");
  });

  it("names a signed-out gh with the one command that fixes it", () => {
    const markup = html(SIGNED_OUT);
    expect(markup).toContain("Signed out");
    expect(markup).toContain("no sign-in to github.com");
    expect(markup).toContain('<code class="code-pill">gh auth login</code>');
  });

  it("draws a provider Maia does not read yet as a muted line with no control, and notes more later", () => {
    const markup = html({
      ...READY,
      providers: [
        ...READY.providers,
        { id: "github", label: "Another host", support: "not_supported" },
      ],
    });
    expect(markup).toContain("Another host: not supported yet");
    expect(markup.match(/<button/gu)).toHaveLength(1);
    expect(markup).toContain("More providers later.");
  });

  it("says why there is no answer and offers to try again", () => {
    const markup = renderToStaticMarkup(
      <SourceControlSection
        read={{
          onCheckAgain: noop,
          status: "failed",
          text: "The Node did not answer.",
        }}
      />,
    );
    expect(markup).toContain("The Node did not answer.");
    expect(markup).toContain("Try again");
  });
});
