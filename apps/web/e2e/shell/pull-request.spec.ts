import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { type CodeHostCall, fakePullRequests, type Refusal } from "../faked.ts";
import { nodeClientOf } from "../node.ts";

import { expectLayoutHolds } from "./layout.ts";
import {
  openIn,
  projectUrl,
  rightPanel,
  shotOf,
  showPanel,
  stackOf,
  watchPage,
} from "./shell.ts";

/**
 * A Session's Pull request pane over a faked code host: the test Node runs no
 * `gh`, so a spec lays the `pr.*` answers over the Node and reads what the
 * page sent. The Session itself is a real worktree Session on the Node.
 */
type Json = Record<string, unknown>;

const AT = "2026-12-01T10:00:00.000Z";
const REPOSITORY = "example/app";
const addressOf = (number: number) =>
  `https://github.com/${REPOSITORY}/pull/${String(number)}`;

const REFUSED: Refusal = {
  code: "storage_conflict",
  message: "That pull request links to this Session already.",
  status: 409,
};

/** The links the faked Node holds, which a link or an unlink changes. */
type Links = {
  links: Json[];
  refuseNextLink: boolean;
  readonly sessionId: string;
};

const linkOf = (sessionId: string, number: number): Json => ({
  allowedAuthors: [],
  createdAt: AT,
  linkId: `prlink_e2e${String(number)}`,
  number,
  repository: REPOSITORY,
  revision: "1",
  sessionId,
  updatedAt: AT,
  watching: false,
});

const receiptOf = (method: string, commandId: string, link: Json): Json => ({
  actorId: "actor_local_user",
  aggregateRevision: link.revision,
  commandId,
  createdAt: AT,
  eventCursor: "1",
  method,
  receiptId: `receipt_e2e${String(link.number)}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: link.linkId, type: "pr-link" },
  updatedAt: AT,
});

const summaryOf = (number: number): Json => ({
  checks: "failing",
  draft: false,
  mergeable: "mergeable",
  observedAt: AT,
  review: "review_required",
  state: "open",
  title: "Fix the build",
  updatedAt: AT,
  url: addressOf(number),
});

const linked = (state: Links, commandId: string, number: number) => {
  const link = linkOf(state.sessionId, number);
  state.links.push(link);
  return {
    commandId,
    delivery: "new",
    link,
    receipt: receiptOf("pr.link", commandId, link),
  };
};

const unlinked = (state: Links, commandId: string, linkId: unknown) => {
  const before = state.links.find((link) => link.linkId === linkId) ?? {};
  state.links = state.links.filter((link) => link.linkId !== linkId);
  const link = { ...before, revision: "2", unlinkedAt: AT };
  return {
    commandId,
    delivery: "new",
    expectedRevision: "1",
    link,
    receipt: receiptOf("pr.unlink", commandId, link),
  };
};

const answerOf =
  (state: Links) =>
  ({ method, parameters }: CodeHostCall): Json | { refusal: Refusal } => {
    const commandId = String(parameters.commandId);
    if (method === "pr.link") {
      if (!state.refuseNextLink)
        return linked(state, commandId, Number(parameters.number));
      state.refuseNextLink = false;
      return { refusal: REFUSED };
    }
    if (method === "pr.unlink")
      return unlinked(state, commandId, parameters.linkId);
    return {
      sessionId: state.sessionId,
      statuses: state.links.map((link) => ({
        link,
        summary: summaryOf(Number(link.number)),
        wakes: { delivered: 0, skipped: 0 },
      })),
    };
  };

/** A worktree Session on the Node, not started: the pane reads a Session's pull requests once it has a worktree. */
const createWorktreeSession = async (title: string) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const key = `${test.info().project.name}_${title.replaceAll(" ", "_")}`;
  const { session } = await client.createSession(
    {
      commandId: `command_web_pr_${key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title,
      workspaceId: stack.seeded.workspaces.docs,
      worktree: { baseRef: "main" },
    },
    { messageId: `request_web_pr_create_${key}` },
  );
  return session.id;
};

/** Opens the Session and its Pull request pane in the right panel. */
const openPane = async (page: Page, sessionId: string) => {
  await openIn(page, await projectUrl("docs", `/s/${sessionId}`));
  await showPanel(page);
  await rightPanel(page).getByRole("button", { name: "Open a pane" }).click();
  await page.getByRole("menuitem", { name: /^Pull request/u }).click();
  return page.getByRole("tabpanel", { name: /^Pull request( |$)/u });
};

const faked = async (page: Page, title: string, refuseNextLink = false) => {
  const sessionId = await createWorktreeSession(title);
  const state: Links = { links: [], refuseNextLink, sessionId };
  const fake = await fakePullRequests(page, answerOf(state));
  return { fake, sessionId, state };
};

const writesOf = (calls: readonly CodeHostCall[]) =>
  calls.filter(({ method }) => method !== "pr.status");

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "a Session's Pull request pane",
  { tag: "@flow:review-pull-request" },
  () => {
    test("links a pull request by its address, shows its state and checks, and unlinks it", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { fake, sessionId } = await faked(page, "Link a pull request");
      const pane = await openPane(page, sessionId);
      await expect(pane.getByText(/No pull request links/u)).toBeVisible();
      const field = pane.getByRole("textbox", {
        name: "Link existing pull request",
      });
      await field.fill("not a pull request");
      await expect(pane.getByText(/That is not a pull request/u)).toBeVisible();
      await expect(pane.getByRole("button", { name: "Link" })).toBeDisabled();
      await field.fill(`${addressOf(12)}/files`);
      await expect(pane.getByText(/through this computer's gh/u)).toBeVisible();
      await pane.getByRole("button", { name: "Link" }).click();
      const card = pane.getByRole("article", { name: "Pull request #12" });
      await expect(card.getByText("Fix the build")).toBeVisible();
      await expect(card.getByText("Open", { exact: true })).toBeVisible();
      await expect(card.getByText("Checks failing")).toBeVisible();
      await expect(card.getByText("Review required")).toBeVisible();
      await expect(
        card.getByRole("link", { name: /Open pull request/u }),
      ).toHaveAttribute("href", addressOf(12));
      await expect(field).toHaveValue("");
      await expectLayoutHolds(page);
      await shotOf(page, "pull-request-linked", "light");
      await card
        .getByRole("button", { name: "Unlink pull request #12" })
        .click();
      await expect(card).toHaveCount(0);
      await expect(pane.getByText(/No pull request links/u)).toBeVisible();
      const [link, unlink] = writesOf(fake.calls());
      expect(link).toEqual({
        method: "pr.link",
        parameters: {
          commandId: expect.any(String),
          number: 12,
          repository: REPOSITORY,
          sessionId,
        },
      });
      expect(unlink).toEqual({
        method: "pr.unlink",
        parameters: {
          commandId: expect.any(String),
          expectedRevision: "1",
          linkId: "prlink_e2e12",
        },
      });
      expect(watched.failed).toEqual([]);
      expect(watched.errors).toEqual([]);
    });

    test("shows the Node's words when it refuses a link, and the next link goes through", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { fake, sessionId } = await faked(page, "Refuse a link", true);
      const pane = await openPane(page, sessionId);
      const field = pane.getByRole("textbox", {
        name: "Link existing pull request",
      });
      await field.fill(`${REPOSITORY}#7`);
      await pane.getByRole("button", { name: "Link" }).click();
      await expect(pane.getByRole("alert")).toHaveText(REFUSED.message);
      await expect(pane.getByRole("article")).toHaveCount(0);
      await field.fill(`${REPOSITORY}#7`);
      await pane.getByRole("button", { name: "Link" }).click();
      await expect(
        pane.getByRole("article", { name: "Pull request #7" }),
      ).toBeVisible();
      await expect(pane.getByRole("alert")).toHaveCount(0);
      expect(writesOf(fake.calls()).map(({ method }) => method)).toEqual([
        "pr.link",
        "pr.link",
      ]);
      // The browser logs the refused request; the page itself logs nothing.
      expect(watched.failed).toEqual(["pr.link 409"]);
      expect(
        watched.errors.filter(
          (error) => !error.includes("Failed to load resource"),
        ),
      ).toEqual([]);
    });
  },
);
