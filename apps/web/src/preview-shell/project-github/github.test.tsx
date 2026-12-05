import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ProjectGithub } from "./github";
import type {
  GithubAccessRead,
  GithubItem,
  GithubList,
  GithubListRead,
  GithubWorkspaceRead,
} from "./model";
import { GithubRow } from "./rows";
import { type GithubReader, GithubReaderProvider } from "./slot";

const NOW = Date.parse("2026-12-04T09:10:12.000Z");
const OBSERVED_AT = "2026-12-04T09:10:00.000Z";
const UPDATED_AT = "2026-12-04T08:40:00.000Z";
const PULL_URL = "https://github.com/example/app/pull/7";

const CONNECTED = {
  host: "github.com",
  permission: "write",
  repository: "example/app",
  state: "connected",
  viewer: "octo-cat",
} as const;

const PULL_REQUEST: GithubItem = {
  author: "octo-cat",
  checks: "failing",
  draft: true,
  mergeable: "conflicting",
  number: 7,
  review: "changes_requested",
  sessionId: "session_one",
  state: "open",
  title: "Fix the parser",
  updatedAt: UPDATED_AT,
  url: PULL_URL,
};

const ISSUE: GithubItem = {
  assignees: ["hubot"],
  author: "octo-cat",
  comments: 3,
  labels: ["bug", "good first issue"],
  number: 8,
  state: "open",
  title: "Crash on start",
  updatedAt: UPDATED_AT,
  url: "https://github.com/example/app/issues/8",
};

const list = (fields: Partial<GithubList> = {}): GithubList => ({
  access: CONNECTED,
  items: [PULL_REQUEST],
  observedAt: OBSERVED_AT,
  refreshing: false,
  ...fields,
});

const noop = () => {
  // A press the markup test never makes.
};

const ready = (fields: Partial<GithubList> = {}): GithubListRead => ({
  list: list(fields),
  loadMore: noop,
  more: { status: "idle" },
  refresh: noop,
  status: "ready",
});

const accessOf = (access: GithubList["access"]): GithubAccessRead => ({
  answer: { access, observedAt: OBSERVED_AT, refreshing: false },
  refresh: noop,
  status: "ready",
});

const WORKSPACE_READY: GithubWorkspaceRead = {
  status: "ready",
  workspaceId: "workspace_one",
};

/** The tab's markup, and the ids it read with, in order: the Project's, then the Workspace's. */
const renderWith = (
  read: GithubListRead,
  access: GithubAccessRead = accessOf(CONNECTED),
  workspace: GithubWorkspaceRead = WORKSPACE_READY,
) => {
  const asked: string[] = [];
  const reader: GithubReader = {
    useAccess: (workspaceId) => {
      asked.push(workspaceId);
      return access;
    },
    useList: (workspaceId) => {
      asked.push(workspaceId);
      return read;
    },
    useNow: () => NOW,
    useWorkspace: (projectId) => {
      asked.push(projectId);
      return workspace;
    },
  };
  const html = renderToStaticMarkup(
    <GithubReaderProvider reader={reader}>
      <ProjectGithub
        projectId="project_one"
        sessionHref={(id) => `/preview/s/${id}`}
      />
    </GithubReaderProvider>,
  );
  return { asked, html };
};

const markupOf = (...input: Parameters<typeof renderWith>) =>
  renderWith(...input).html;

describe("the GitHub tab", () => {
  it("opens on the open pull requests, and says what it reads and as whom", () => {
    const html = markupOf(ready());
    expect(html).toContain("example/app");
    expect(html).toContain("octo-cat");
    expect(html).toContain("write");
    expect(html).toContain("Fix the parser");
    expect(html).toMatch(/aria-pressed="true"[^>]*>(?:<[^>]*>)*Open/u);
  });

  it("opens each pull request on GitHub in a new tab, without handing the page over", () => {
    const html = markupOf(ready());
    expect(html).toContain(`href="${PULL_URL}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("says how old the list is, in seconds, and that a newer read is under way", () => {
    expect(markupOf(ready())).toContain("Updated 12 s ago");
    expect(markupOf(ready({ refreshing: true }))).toContain("Refreshing");
  });

  it("says quietly why the list is an older one", () => {
    const html = markupOf(ready({ refreshError: "rate_limited" }));
    expect(html).toMatch(/rate limit/iu);
    expect(html).toContain("Fix the parser");
  });

  it("links the Session that linked a pull request", () => {
    expect(markupOf(ready())).toContain('href="/preview/s/session_one"');
  });

  it("offers more only while the Node names a next page", () => {
    expect(markupOf(ready())).not.toContain("Load more");
    expect(markupOf(ready({ nextCursor: "Y3Vyc29yOjE" }))).toContain(
      "Load more",
    );
  });

  it("says an empty list is empty", () => {
    expect(markupOf(ready({ items: [] }))).toContain("No open pull requests");
  });

  it("shows a skeleton while the list loads, and the filters stay", () => {
    const html = markupOf({ status: "loading" });
    expect(html).toContain("Loading");
    expect(html).toContain("Mine");
  });

  it("says a failed list read in the page's words", () => {
    expect(
      markupOf({ status: "failed", text: "The Node did not answer." }),
    ).toContain("The Node did not answer.");
  });
});

describe("a refused access", () => {
  const signedOut = {
    command: "gh auth login",
    host: "github.com",
    reason: "gh has no sign-in to github.com.",
    repository: "example/app",
    state: "gh_signed_out",
  } as const;

  it("shows the reason and the fix as copyable text, in place of the lists", () => {
    const html = markupOf(ready(), accessOf(signedOut));
    expect(html).toContain("gh has no sign-in to github.com.");
    expect(html).toContain("<code");
    expect(html).toContain("gh auth login");
    expect(html).toContain('aria-label="Copy gh auth login"');
    expect(html).not.toContain("Fix the parser");
    expect(html).not.toContain("Mine");
  });

  it("shows only the reason when there is no command to run", () => {
    const html = markupOf(
      ready(),
      accessOf({
        host: "github.com",
        reason: "GitHub did not answer in time.",
        repository: "example/app",
        state: "unavailable",
      }),
    );
    expect(html).toContain("GitHub did not answer in time.");
    expect(html).not.toContain("<code");
  });

  it("explains a remote that is not on GitHub, and a checkout with no remote", () => {
    const unsupported = markupOf(
      ready(),
      accessOf({
        reason: "The remote is not on github.com.",
        remote: "https://code.example/app.git",
        state: "not_supported",
      }),
    );
    expect(unsupported).toContain("The remote is not on github.com.");
    expect(unsupported).not.toContain("Fix the parser");
    const none = markupOf(
      ready(),
      accessOf({ reason: "This checkout has no remote.", state: "no_remote" }),
    );
    expect(none).toContain("This checkout has no remote.");
  });

  it("lets a later list answer that refuses win over an access that said connected", () => {
    const html = markupOf(
      ready({
        access: {
          command: "gh auth login",
          host: "github.com",
          reason: "gh has no sign-in to github.com.",
          repository: "example/app",
          state: "gh_signed_out",
        },
        items: [],
      }),
    );
    expect(html).toContain("gh auth login");
    expect(html).not.toContain("Mine");
  });

  it("says a failed or loading access in a line, with no lists", () => {
    expect(
      markupOf(ready(), { status: "failed", text: "The Node did not answer." }),
    ).toContain("The Node did not answer.");
    expect(markupOf(ready(), { status: "loading" })).toContain("Loading");
  });
});

describe("the Project's Workspace", () => {
  it("reads the repository of the Workspace the Project names, not the Project", () => {
    expect(renderWith(ready()).asked).toEqual([
      "project_one",
      "workspace_one",
      "workspace_one",
    ]);
  });

  it("says a Project with no ready Workspace has no checkout to read, and reads nothing else", () => {
    const { asked, html } = renderWith(ready(), accessOf(CONNECTED), {
      status: "ready",
    });
    expect(html).toContain("no ready Workspace");
    expect(html).not.toContain("example/app");
    expect(asked).toEqual(["project_one"]);
  });

  it("says a failed Workspace read with a way to try again, and a loading one with a skeleton", () => {
    const failed = renderWith(ready(), accessOf(CONNECTED), {
      retry: noop,
      status: "failed",
      text: "The Node did not answer.",
    });
    expect(failed.html).toContain("The Node did not answer.");
    expect(failed.html).toContain("Try again");
    expect(failed.asked).toEqual(["project_one"]);
    const loading = renderWith(ready(), accessOf(CONNECTED), {
      status: "loading",
    });
    expect(loading.html).not.toContain("example/app");
    expect(loading.asked).toEqual(["project_one"]);
  });
});

describe("a row", () => {
  const rowHtml = (item: GithubItem) =>
    renderToStaticMarkup(
      <ul>
        <GithubRow
          item={item}
          now={NOW}
          sessionHref={(id) => `/preview/s/${id}`}
        />
      </ul>,
    );

  it("shows a pull request's number, title, author, draft, review, checks, merge state and age", () => {
    const html = rowHtml(PULL_REQUEST);
    expect(html).toContain("#7");
    expect(html).toContain("Fix the parser");
    expect(html).toContain("octo-cat");
    expect(html).toContain("Draft");
    expect(html).toContain("Changes requested");
    expect(html).toContain("Checks failing");
    expect(html).toContain("Conflicts");
    expect(html).toContain("30m ago");
  });

  it("shows an issue's number, title, author, labels, assignees, comments and age", () => {
    const html = rowHtml(ISSUE);
    expect(html).toContain("#8");
    expect(html).toContain("Crash on start");
    expect(html).toContain("octo-cat");
    expect(html).toContain("bug");
    expect(html).toContain("good first issue");
    expect(html).toContain("hubot");
    expect(html).toContain("3 comments");
    expect(html).toContain("30m ago");
    expect(html).toContain('href="https://github.com/example/app/issues/8"');
  });

  it("gives no link for an address that is not a web address", () => {
    const html = rowHtml({ ...ISSUE, url: "javascript:alert(1)" });
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Crash on start");
  });
});
