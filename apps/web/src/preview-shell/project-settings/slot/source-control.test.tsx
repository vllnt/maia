import type { CodeHostAccess } from "@maiaos/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type GithubReader, GithubReaderProvider } from "../../project-github";

import { SourceControlSection } from "./source-control";

const noop = () => {
  // A press the markup test never makes.
};

const MAIN = { workspaceId: "workspace_main" };

const readerOf = (
  access: CodeHostAccess,
  { workspaceId }: { readonly workspaceId?: string } = MAIN,
): GithubReader => ({
  useAccess: () => ({
    answer: {
      access,
      observedAt: "2026-12-05T13:00:00.000Z",
      refreshing: false,
    },
    refresh: noop,
    status: "ready",
  }),
  useList: () => ({ status: "loading" }),
  useNow: () => 0,
  useWorkspace: () => ({
    status: "ready",
    ...(workspaceId === undefined ? {} : { workspaceId }),
  }),
});

const html = (reader: GithubReader) =>
  renderToStaticMarkup(
    <GithubReaderProvider reader={reader}>
      <SourceControlSection projectId="project_web" />
    </GithubReaderProvider>,
  );

describe("Project settings › Source control", () => {
  it("shows the repository and that its issues and pull requests are readable", () => {
    const markup = html(
      readerOf({
        host: "github.com",
        permission: "write",
        repository: "example-org/example-repo",
        state: "connected",
        viewer: "example-user",
      }),
    );
    expect(markup).toContain("example-org/example-repo on github.com");
    expect(markup).toContain(
      "Issues and pull requests are readable as example-user (write).",
    );
    expect(markup).not.toContain("Fix in Settings");
  });

  it("leads a signed-out gh to the Workspace's Settings section", () => {
    const markup = html(
      readerOf({
        command: "gh auth login",
        host: "github.com",
        reason: "The gh CLI on this Node has no sign-in to github.com.",
        repository: "example-org/example-repo",
        state: "gh_signed_out",
      }),
    );
    expect(markup).toContain("GitHub CLI signed out");
    expect(markup).toContain('href="/preview/settings/source-control"');
  });

  it("names a remote on a host Maia does not read, with no Settings link", () => {
    const markup = html(
      readerOf({
        host: "git.example.com",
        reason:
          "The remote origin on git.example.com is not a GitHub repository.",
        remote: "origin",
        state: "not_supported",
      }),
    );
    expect(markup).toContain("Not on a supported code host");
    expect(markup).not.toContain("Fix in Settings");
  });

  it("says when the Project has no checkout to read", () => {
    const markup = html(
      readerOf({ reason: "No remote.", state: "no_remote" }, {}),
    );
    expect(markup).toContain("This Project has no ready checkout to read.");
  });
});
