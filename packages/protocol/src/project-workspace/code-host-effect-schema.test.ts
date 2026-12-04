import { describe, expect, it } from "vitest";

import {
  codeHostAccessSchema,
  workspaceCodeHostAccessShowParametersSchema,
  workspaceCodeHostAccessShowResultSchema,
  workspaceCodeHostIssuesListParametersSchema,
  workspaceCodeHostIssuesListResultSchema,
  workspaceCodeHostPullRequestsListParametersSchema,
  workspaceCodeHostPullRequestsListResultSchema,
} from "./contract.js";

const accepted = (
  schema: { readonly safeParse: (value: unknown) => { success: boolean } },
  values: readonly unknown[],
) => values.map((value) => schema.safeParse(value).success);

const connected = {
  host: "github.com",
  permission: "write",
  repository: "acme/app",
  state: "connected",
  viewer: "octo-cat",
} as const;
const signedOut = {
  command: "gh auth login",
  host: "github.com",
  reason: "The gh CLI on this Node is signed out of github.com.",
  repository: "acme/app",
  state: "gh_signed_out",
} as const;
const fresh = {
  observedAt: "2026-12-04T10:00:00.000Z",
  refreshing: false,
  workspaceId: "workspace_app",
} as const;
const pullRequest = {
  author: "octo-cat",
  checks: "passing",
  draft: false,
  mergeable: "mergeable",
  number: 12,
  review: "approved",
  sessionId: "session_1",
  state: "open",
  title: "Add the panel",
  updatedAt: "2026-12-04T09:59:00Z",
  url: "https://github.com/acme/app/pull/12",
} as const;
const issue = {
  assignees: ["octo-cat"],
  author: "dependabot[bot]",
  comments: 3,
  labels: ["bug", "good first issue"],
  number: 7,
  state: "open",
  title: "It breaks",
  updatedAt: "2026-12-04T09:59:00Z",
  url: "https://github.com/acme/app/issues/7",
} as const;
const list = {
  limit: 25,
  state: "open",
  workspaceId: "workspace_app",
} as const;

const pulls = (item: unknown) => ({
  ...fresh,
  access: connected,
  items: [item],
  method: "workspace.code-host.pull-requests.list",
});
const issues = (item: unknown) => ({
  ...fresh,
  access: connected,
  items: [item],
  method: "workspace.code-host.issues.list",
});

describe("code host access", () => {
  it("names one state, with a reason for every refusal", () => {
    expect(
      accepted(codeHostAccessSchema, [
        connected,
        signedOut,
        { ...signedOut, command: undefined, state: "gh_missing" },
        { ...signedOut, state: "no_access" },
        { ...signedOut, state: "host_authority_off" },
        { ...signedOut, state: "rate_limited" },
        { ...signedOut, state: "unavailable" },
        { reason: "No remote.", remote: "origin", state: "not_supported" },
        { reason: "No remote.", state: "no_remote" },
        { ...connected, viewer: "octo_acme" },
        { ...connected, permission: "owner" },
        { ...connected, viewer: "not a login" },
        { ...signedOut, reason: undefined },
        { ...signedOut, reason: "two\nlines" },
        { ...signedOut, state: "connected" },
        { state: "no_remote" },
      ]),
    ).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("shows access with its freshness", () => {
    const result = {
      ...fresh,
      access: connected,
      method: "workspace.code-host.access.show",
    };
    expect(
      accepted(workspaceCodeHostAccessShowResultSchema, [
        result,
        { ...result, refreshError: "rate_limited", refreshing: true },
        { ...result, refreshError: "signed_out" },
        { ...result, observedAt: "yesterday" },
      ]),
    ).toEqual([true, true, false, false]);
    expect(
      accepted(workspaceCodeHostAccessShowParametersSchema, [
        { workspaceId: "workspace_app" },
        { refresh: true, workspaceId: "workspace_app" },
        { refresh: "yes", workspaceId: "workspace_app" },
        {},
      ]),
    ).toEqual([true, true, false, false]);
  });
});

describe("code host lists", () => {
  it("bound the page and take only open or closed", () => {
    expect(
      accepted(workspaceCodeHostPullRequestsListParametersSchema, [
        list,
        { ...list, afterCursor: "Y3Vyc29yOjEz", draft: true, mine: true },
        { ...list, refresh: true, state: "closed" },
        { ...list, limit: 50 },
        { ...list, limit: 0 },
        { ...list, limit: 51 },
        { ...list, state: "all" },
        { ...list, afterCursor: "a b" },
        { ...list, afterCursor: "x".repeat(257) },
        { limit: 25, workspaceId: "workspace_app" },
      ]),
    ).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(
      accepted(workspaceCodeHostIssuesListParametersSchema, [
        { ...list, mine: true },
        { ...list, limit: 51 },
      ]),
    ).toEqual([true, false]);
  });

  it("hold items only while the repository is readable", () => {
    const result = {
      ...fresh,
      access: connected,
      items: [pullRequest],
      method: "workspace.code-host.pull-requests.list",
      nextCursor: "Y3Vyc29yOjEz",
    };
    expect(
      accepted(workspaceCodeHostPullRequestsListResultSchema, [
        result,
        { ...result, items: [], nextCursor: undefined },
        { ...result, access: signedOut, items: [], nextCursor: undefined },
        { ...result, access: signedOut },
        { ...result, access: signedOut, items: [] },
        { ...result, items: Array.from({ length: 51 }, () => pullRequest) },
      ]),
    ).toEqual([true, true, true, false, false, false]);
  });

  it("checks each pull request and issue field", () => {
    expect(
      accepted(workspaceCodeHostPullRequestsListResultSchema, [
        pulls({ ...pullRequest, state: "merged" }),
        pulls({
          draft: true,
          number: 1,
          state: "open",
          title: "Ghost author",
          updatedAt: "2026-12-04T09:59:00Z",
          url: "https://github.com/acme/app/pull/1",
        }),
        pulls({ ...pullRequest, url: "http://github.com/acme/app/pull/12" }),
        pulls({ ...pullRequest, url: "https://user:pw@github.com/x" }),
        pulls({ ...pullRequest, number: 0 }),
        pulls({ ...pullRequest, checks: "unknown" }),
        pulls({ ...pullRequest, title: "a\u0007b" }),
      ]),
    ).toEqual([true, true, false, false, false, false, false]);
    expect(
      accepted(workspaceCodeHostIssuesListResultSchema, [
        issues(issue),
        issues({ ...issue, state: "merged" }),
        issues({ ...issue, labels: Array.from({ length: 11 }, () => "x") }),
        issues({ ...issue, comments: -1 }),
      ]),
    ).toEqual([true, false, false, false]);
  });
});
