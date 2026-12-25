import { expect, type Page, test } from "@playwright/test";

import {
  type CodeHostFake,
  fakeCodeHost,
} from "../../codex/faked/code-host.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectQuiet,
  openIn,
  projectUrl,
  rightPanel,
  seededOf,
  shotOf,
  showPanel,
  watchPage,
} from "../layout/shell.ts";

/**
 * A Project's GitHub tab over a faked Node: the test Node runs no `gh`, so a
 * spec lays the code host answers over `workspace.code-host.*` and reads the
 * parameters the page sent. Every other request reaches the Node untouched.
 */
const REPOSITORY = "https://github.com/example/app";
const OBSERVED_AT = () => new Date().toISOString();
const MORE = "Y3Vyc29yOjE";

const CONNECTED = {
  host: "github.com",
  permission: "write",
  repository: "example/app",
  state: "connected",
  viewer: "octo-cat",
} as const;

const SIGNED_OUT = {
  command: "gh auth login",
  host: "github.com",
  reason: "gh has no sign-in to github.com.",
  repository: "example/app",
  state: "gh_signed_out",
} as const;

type Json = Record<string, unknown>;

const pullRequest = (number: number, fields: Json = {}): Json => ({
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

const issue = (number: number, fields: Json = {}): Json => ({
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
type Host = {
  access: Json;
  /** List reads that answer a body the page cannot read, before the good ones. */
  brokenLists: number;
  /** Holds the second page until it settles. */
  heldMore?: Promise<unknown>;
  /** Reads that answer `refreshing`, then the settled answer. */
  refreshingReads: number;
  sessionId?: string;
};

const answerOf =
  (host: Host) =>
  async ({
    method,
    parameters,
  }: {
    method: string;
    parameters: Json;
  }): Promise<Json> => {
    const base = {
      access: host.access,
      observedAt: OBSERVED_AT(),
      refreshing: false,
    };
    if (method === "workspace.code-host.access.show") return base;
    if (host.brokenLists > 0) {
      host.brokenLists -= 1;
      return { ...base, items: "not a list" };
    }
    const connected = host.access.state === "connected";
    const refreshing = host.refreshingReads > 0;
    if (refreshing) host.refreshingReads -= 1;
    if (method === "workspace.code-host.issues.list")
      return {
        ...base,
        items: connected ? [issue(31), issue(30, { labels: [] })] : [],
        refreshing,
      };
    if (!connected) return { ...base, items: [] };
    if (parameters.afterCursor === MORE) {
      await host.heldMore;
      return { ...base, items: [pullRequest(10)] };
    }
    if (parameters.state === "closed")
      return {
        ...base,
        items: [pullRequest(5, { state: "merged", title: "Merged work" })],
      };
    return {
      ...base,
      items: [
        pullRequest(12, {
          sessionId: host.sessionId,
          title: "Fix the parser",
        }),
        pullRequest(11, { draft: true, title: "Draft the docs" }),
      ],
      nextCursor: MORE,
      refreshing,
    };
  };

const panelOf = (page: Page) => rightPanel(page).getByRole("tabpanel");

/** Opens the GitHub tab with one press: the Project's page, the panel on a narrow window, the tab. */
const openGithub = async (page: Page) => {
  await openIn(page, await projectUrl("web"));
  await showPanel(page);
  await rightPanel(page)
    .getByRole("tab", { name: /GitHub/u })
    .click();
  await expect(
    rightPanel(page).getByRole("tab", { name: /GitHub/u }),
  ).toHaveAttribute("aria-selected", "true");
};

const callsOf = (fake: CodeHostFake) =>
  fake.calls().map(({ method, parameters }) => ({
    method: method.replace("workspace.code-host.", ""),
    parameters,
  }));

/** The group of choices a filter row holds. */
const choice = (page: Page, group: string, name: string) =>
  panelOf(page).getByRole("group", { name: group }).getByRole("button", {
    exact: true,
    name,
  });

const lastList = (fake: CodeHostFake) =>
  callsOf(fake).findLast(({ method }) => method.endsWith(".list"));

/** A faked code host the page reads, and the state a test changes between reads. */
const connected = async (page: Page, host?: Partial<Host>) => {
  const seeded = await seededOf();
  const state: Host = {
    access: CONNECTED,
    brokenLists: 0,
    refreshingReads: 0,
    sessionId: seeded.sessions.review,
    ...host,
  };
  const fake = await fakeCodeHost(page, answerOf(state));
  return { fake, seeded, state };
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe("a Project's GitHub tab", { tag: "@flow:project-github" }, () => {
  test("opens on the open pull requests with one press, and each row opens GitHub", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const { fake, seeded } = await connected(page);
    await openGithub(page);
    const panel = panelOf(page);
    await expect(panel.getByText("example/app")).toBeVisible();
    await expect(panel.getByText(/octo-cat/u).first()).toBeVisible();
    const rows = panel
      .getByRole("list", { name: "Pull requests" })
      .getByRole("listitem");
    await expect(rows).toHaveCount(2);
    const link = panel.getByRole("link", { name: /Fix the parser/u });
    await expect(link).toHaveAttribute("href", `${REPOSITORY}/pull/12`);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/u);
    await expect(rows.nth(0)).toContainText("#12");
    await expect(rows.nth(0)).toContainText("Approved");
    await expect(rows.nth(0)).toContainText("Checks passing");
    await expect(rows.nth(1)).toContainText("Draft");
    // The pull request a Session linked opens that Session inside the app.
    const session = rows.nth(0).getByRole("link", { name: /Session/u });
    await expect(session).toHaveAttribute(
      "href",
      new RegExp(`/s/${seeded.sessions.review ?? ""}$`, "u"),
    );
    await expect(panel.getByText(/Updated (?:\d+ s|just now)/u)).toBeVisible();
    // The reads name the Project's own Workspace, the checkout that holds its remote, never the page's container.
    const workspaceId = seeded.workspaces.web;
    expect(callsOf(fake)).toEqual([
      { method: "access.show", parameters: { workspaceId } },
      {
        method: "pull-requests.list",
        parameters: { limit: 30, state: "open", workspaceId },
      },
    ]);
    await expectLayoutHolds(page);
    await shotOf(page, "github-connected", "light");
    expectQuiet(watched);
  });

  test("a filter sends its own parameters, and the list follows it", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const { fake } = await connected(page);
    await openGithub(page);
    const panel = panelOf(page);
    await choice(page, "State", "Closed").click();
    await expect(panel.getByText("Merged work")).toBeVisible();
    expect(lastList(fake)?.parameters).toMatchObject({ state: "closed" });
    await choice(page, "State", "Open").click();
    await choice(page, "Author", "Mine").click();
    await expect(choice(page, "Author", "Mine")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect
      .poll(() => lastList(fake)?.parameters)
      .toMatchObject({ mine: true, state: "open" });
    await choice(page, "Draft", "Draft").click();
    await expect
      .poll(() => lastList(fake)?.parameters)
      .toMatchObject({ draft: true, mine: true });
    await choice(page, "Draft", "Ready").click();
    await expect
      .poll(() => lastList(fake)?.parameters)
      .toMatchObject({ draft: false, mine: true });
    // The page shares an answer between identical reads for a moment, so the last
    // check asks for a list no earlier step did: closed, and mine.
    await choice(page, "State", "Closed").click();
    await choice(page, "Draft", "Any").click();
    await expect
      .poll(() => lastList(fake)?.parameters)
      .toMatchObject({ mine: true, state: "closed" });
    await expect
      .poll(() => lastList(fake)?.parameters)
      .not.toHaveProperty("draft");
    expectQuiet(watched);
  });

  test("switches to the issues, which have no draft filter", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const { fake } = await connected(page);
    await openGithub(page);
    const panel = panelOf(page);
    await choice(page, "Show", "Issues").click();
    const rows = panel
      .getByRole("list", { name: "Issues" })
      .getByRole("listitem");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("#31");
    await expect(rows.nth(0)).toContainText("bug");
    await expect(rows.nth(0)).toContainText("hubot");
    await expect(rows.nth(0)).toContainText("2 comments");
    await expect(
      rows.nth(0).getByRole("link", { name: /Issue 31/u }),
    ).toHaveAttribute("href", `${REPOSITORY}/issues/31`);
    await expect(panel.getByRole("group", { name: "Draft" })).toHaveCount(0);
    const asked = lastList(fake);
    expect(asked?.method).toBe("issues.list");
    expect(asked?.parameters).not.toHaveProperty("draft");
    await expectLayoutHolds(page);
    await shotOf(page, "github-issues", "light");
    await choice(page, "Show", "Pull requests").click();
    await expect(
      panel.getByRole("link", { name: /Fix the parser/u }),
    ).toBeVisible();
    expectQuiet(watched);
  });

  test("Load more adds the next page after the cursor and ends with the last one", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const { fake } = await connected(page);
    await openGithub(page);
    const panel = panelOf(page);
    const more = panel.getByRole("button", { name: "Load more" });
    await expect(more).toBeVisible();
    await more.click();
    await expect(
      panel.getByRole("list", { name: "Pull requests" }).getByRole("listitem"),
    ).toHaveCount(3);
    expect(lastList(fake)?.parameters).toMatchObject({ afterCursor: MORE });
    await expect(more).toHaveCount(0);
    expectQuiet(watched);
  });

  test("pages Load more added stay with their filter, and a Refresh drops one still loading", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const held = Promise.withResolvers<boolean>();
    const { state } = await connected(page);
    await openGithub(page);
    const panel = panelOf(page);
    const rows = panel
      .getByRole("list", { name: "Pull requests" })
      .getByRole("listitem");
    await panel.getByRole("button", { name: "Load more" }).click();
    await expect(rows).toHaveCount(3);
    await choice(page, "State", "Closed").click();
    await expect(rows).toHaveCount(1);
    await choice(page, "State", "Open").click();
    await expect(rows).toHaveCount(2);
    state.heldMore = held.promise;
    await panel.getByRole("button", { name: "Load more" }).click();
    await panel.getByRole("button", { name: "Refresh" }).click();
    held.resolve(true);
    await expect(
      panel.getByRole("button", { name: "Load more" }),
    ).toBeEnabled();
    await expect(rows).toHaveCount(2);
    expectQuiet(watched);
  });

  test("a list that could not be read offers Try again, which reads it now", async ({
    page,
  }) => {
    const { fake } = await connected(page, { brokenLists: 1 });
    await openGithub(page);
    const panel = panelOf(page);
    const again = panel.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();
    const reads = callsOf(fake).length;
    await again.click();
    await expect(
      panel.getByRole("list", { name: "Pull requests" }).getByRole("listitem"),
    ).toHaveCount(2);
    expect(callsOf(fake).length).toBeGreaterThan(reads);
  });

  test("Refresh reads the host now, and a read that is still refreshing is read again until it settles", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const { fake } = await connected(page, { refreshingReads: 1 });
    await openGithub(page);
    const panel = panelOf(page);
    await expect(panel.getByText(/Refreshing/u)).toBeVisible();
    // The Node answered from its cache and reads the host behind it: the page reads again by itself.
    await expect(panel.getByText(/Refreshing/u)).toHaveCount(0);
    const lists = () =>
      callsOf(fake).filter(({ method }) => method === "pull-requests.list");
    expect(lists()).toHaveLength(2);
    expect(lists().every(({ parameters }) => !("refresh" in parameters))).toBe(
      true,
    );
    await panel.getByRole("button", { name: "Refresh" }).click();
    await expect
      .poll(() => lastList(fake)?.parameters)
      .toMatchObject({ refresh: true });
    await expect(
      panel.getByRole("list", { name: "Pull requests" }).getByRole("listitem"),
    ).toHaveCount(2);
    expectQuiet(watched);
  });

  test("a refused access shows its reason and its fix as copyable text, in place of the lists", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const { fake, state } = await connected(page, { access: SIGNED_OUT });
    await openGithub(page);
    const panel = panelOf(page);
    await expect(panel.getByText(SIGNED_OUT.reason)).toBeVisible();
    await expect(panel.locator("code")).toHaveText("gh auth login");
    await expect(
      panel.getByRole("button", { name: "Copy gh auth login" }),
    ).toBeVisible();
    await expect(panel.getByRole("list")).toHaveCount(0);
    await expect(panel.getByRole("group", { name: "Show" })).toHaveCount(0);
    expect(callsOf(fake).map(({ method }) => method)).toEqual(["access.show"]);
    await expectLayoutHolds(page);
    await shotOf(page, "github-signed-out", "light");
    // After `gh auth login`, "Check again" asks the host now and the lists come back.
    state.access = CONNECTED;
    await panel.getByRole("button", { name: "Check again" }).click();
    await expect(
      panel.getByRole("list", { name: "Pull requests" }).getByRole("listitem"),
    ).toHaveCount(2);
    expect(
      callsOf(fake).findLast(({ method }) => method === "access.show")
        ?.parameters,
    ).toMatchObject({ refresh: true });
    expectQuiet(watched);
  });

  test("a remote that is not on GitHub, and a checkout with no remote, get a plain explanation", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const { state } = await connected(page, {
      access: {
        reason: "The remote is not on github.com.",
        remote: "https://code.example/app.git",
        state: "not_supported",
      },
    });
    await openGithub(page);
    const panel = panelOf(page);
    await expect(
      panel.getByText("The remote is not on github.com."),
    ).toBeVisible();
    await expect(panel.locator("code")).toHaveCount(0);
    state.access = {
      reason: "This checkout has no remote.",
      state: "no_remote",
    };
    await panel.getByRole("button", { name: "Check again" }).click();
    await expect(panel.getByText("This checkout has no remote.")).toBeVisible();
    expectQuiet(watched);
  });
});
