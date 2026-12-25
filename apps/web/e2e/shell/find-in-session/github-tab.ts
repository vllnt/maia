import { expect, type Page } from "@playwright/test";

import type { CodeHostFake } from "../../codex/faked/code-host.ts";
import { openIn, projectUrl, rightPanel, showPanel } from "../layout/shell.ts";

/**
 * A Project's GitHub tab over a faked Node: the test Node runs no `gh`, so a
 * spec lays the code host answers over `workspace.code-host.*` and reads the
 * parameters the page sent. Every other request reaches the Node untouched.
 */
export const REPOSITORY = "https://github.com/example/app";
export const OBSERVED_AT = () => new Date().toISOString();
export const MORE = "Y3Vyc29yOjE";

export const CONNECTED = {
  host: "github.com",
  permission: "write",
  repository: "example/app",
  state: "connected",
  viewer: "octo-cat",
} as const;

export const SIGNED_OUT = {
  command: "gh auth login",
  host: "github.com",
  reason: "gh has no sign-in to github.com.",
  repository: "example/app",
  state: "gh_signed_out",
} as const;

export type Json = Record<string, unknown>;

export const pullRequest = (number: number, fields: Json = {}): Json => ({
  author: "octo-cat",
  checks: "passing",
  draft: false,
  mergeable: "mergeable",
  number,
  review: "approved",
  state: "open",
  title: `Pull request ${String(number)}`,
  updatedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
  url: `${REPOSITORY}/pull/${String(number)}`,
  ...fields,
});

export const issue = (number: number, fields: Json = {}): Json => ({
  assignees: ["hubot"],
  author: "octo-cat",
  comments: 2,
  labels: ["bug"],
  number,
  state: "open",
  title: `Issue ${String(number)}`,
  updatedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  url: `${REPOSITORY}/issues/${String(number)}`,
  ...fields,
});

/** What the code host answers, which a test changes between reads. */
export type Host = {
  access: Json;
  /** List reads that answer a body the page cannot read, before the good ones. */
  brokenLists: number;
  /** Holds the second page until it settles. */
  heldMore?: Promise<unknown>;
  /** Reads that answer `refreshing`, then the settled answer. */
  refreshingReads: number;
  sessionId?: string;
};

export const panelOf = (page: Page) => rightPanel(page).getByRole("tabpanel");

/** Opens the GitHub tab with one press: the Project's page, the panel on a narrow window, the tab. */
export const openGithub = async (page: Page) => {
  await openIn(page, await projectUrl("web"));
  await showPanel(page);
  await rightPanel(page)
    .getByRole("tab", { name: /GitHub/u })
    .click();
  await expect(
    rightPanel(page).getByRole("tab", { name: /GitHub/u }),
  ).toHaveAttribute("aria-selected", "true");
};

export const callsOf = (fake: CodeHostFake) =>
  fake.calls().map(({ method, parameters }) => ({
    method: method.replace("workspace.code-host.", ""),
    parameters,
  }));

/** The group of choices a filter row holds. */
export const choice = (page: Page, group: string, name: string) =>
  panelOf(page).getByRole("group", { name: group }).getByRole("button", {
    exact: true,
    name,
  });

export const lastList = (fake: CodeHostFake) =>
  callsOf(fake).findLast(({ method }) => method.endsWith(".list"));
