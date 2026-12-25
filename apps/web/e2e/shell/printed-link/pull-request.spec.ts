import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { answer, operationOf, type Refusal } from "../../codex/faked.ts";
import {
  type CodeHostCall,
  fakePullRequests,
} from "../../codex/faked/code-host.ts";
import { nodeClientOf } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  openIn,
  projectUrl,
  rightPanel,
  shotOf,
  showPanel,
  stackOf,
  type Theme,
  watchPage,
} from "../layout/shell.ts";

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
  expireNextMerge?: boolean;
  links: Json[];
  merged: Set<number>;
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

const HEAD_SHA = "1234567890abcdef1234567890abcdef12345678";
const MERGE_SHA = "abcdef1234567890abcdef1234567890abcdef12";

const summaryOf = (number: number, merged = false): Json => ({
  checks: merged ? "passing" : "failing",
  draft: false,
  mergeable: "mergeable",
  observedAt: AT,
  review: merged ? "approved" : "review_required",
  state: merged ? "merged" : "open",
  title: number === 13 ? "Tighten checks" : "Fix the build",
  updatedAt: AT,
  url: addressOf(number),
});

const mergePreviewOf = (state: Links, commandId: string, parameters: Json) => {
  const number = Number(parameters.number);
  const validUntil = state.expireNextMerge
    ? "2020-01-01T00:00:00.000Z"
    : new Date(Date.now() + 60_000).toISOString();
  state.expireNextMerge = false;
  return {
    allowedMethods: ["squash", "merge", "rebase"],
    base: "main",
    commandId,
    head: "fix/panel",
    headRevision: HEAD_SHA,
    inputDigest: "d".repeat(64),
    mergeMethod: String(parameters.mergeMethod ?? "squash"),
    mergeState: "clean",
    number,
    proof: "p".repeat(43),
    repository: REPOSITORY,
    title: number === 13 ? "Tighten checks" : "Fix the build",
    url: addressOf(number),
    validUntil,
  };
};

const mergeConfirmOf = (state: Links, commandId: string, parameters: Json) => {
  const number = Number(parameters.number);
  const already = state.merged.has(number);
  state.merged.add(number);
  return {
    commandId,
    delivery: already ? "duplicate" : "new",
    headRevision: HEAD_SHA,
    mergeMethod: String(parameters.mergeMethod ?? "squash"),
    mergeRevision: MERGE_SHA,
    number,
    outcome: "merged",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "2",
      commandId,
      createdAt: AT,
      eventCursor: "2",
      method: "pr.merge.confirm",
      receiptId: `receipt_merge_${String(number)}`,
      schemaVersion: 1,
      state: "succeeded",
      target: { id: `example:app:${String(number)}`, type: "pull-request" },
      updatedAt: AT,
    },
    repository: REPOSITORY,
    url: addressOf(number),
  };
};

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
    if (method === "pr.merge.preview")
      return mergePreviewOf(state, commandId, parameters);
    if (method === "pr.merge.confirm")
      return mergeConfirmOf(state, commandId, parameters);
    return {
      sessionId: state.sessionId,
      statuses: state.links.map((link) => {
        const number = Number(link.number);
        return {
          link,
          summary: summaryOf(number, state.merged.has(number)),
          wakes: { delivered: 0, skipped: 0 },
        };
      }),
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
const openPane = async (
  page: Page,
  sessionId: string,
  theme: Theme = "light",
) => {
  await openIn(page, await projectUrl("docs", `/s/${sessionId}`), { theme });
  await showPanel(page);
  await rightPanel(page).getByRole("button", { name: "Open a pane" }).click();
  await page.getByRole("menuitem", { name: /^Pull request/u }).click();
  return page.getByRole("tabpanel", { name: /^Pull request( |$)/u });
};

const faked = async (page: Page, title: string, refuseNextLink = false) => {
  const sessionId = await createWorktreeSession(title);
  const state: Links = {
    links: [],
    merged: new Set(),
    refuseNextLink,
    sessionId,
  };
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

    test("keeps the link form after the Summary rows in a short window, never over them", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await page.setViewportSize({
        height: 420,
        width: page.viewportSize()?.width ?? 1440,
      });
      const { sessionId, state } = await faked(page, "Short window form");
      state.links.push(linkOf(sessionId, 12));
      const pane = await openPane(page, sessionId);
      const card = pane.getByRole("article", { name: /^Pull request #/u });
      const form = pane.getByRole("form", {
        name: "Link an existing pull request",
      });
      const rows = [
        card.getByText("No conflicts with the base branch"),
        card.getByText("Checks failing"),
        card.getByText("Review required"),
        card.getByText("Watch CI and fix"),
        card.getByText(/^Off: the Session hears nothing/u),
      ];
      /** The form starts below every row, and each row, once in view, shows on top where it sits. */
      const expectUncovered = async () => {
        const formBox = await form.boundingBox();
        const boxes = await Promise.all(rows.map((row) => row.boundingBox()));
        expect(
          boxes.every(
            (box) =>
              box !== null && (formBox?.y ?? 0) >= box.y + box.height - 1,
          ),
          "the link form lies over a Summary row",
        ).toBe(true);
        await rows.reduce(async (previous, row) => {
          await previous;
          await row.scrollIntoViewIfNeeded();
          await expect(row).toBeInViewport();
          expect(
            await row.evaluate((element) => {
              const box = element.getBoundingClientRect();
              const hit = document.elementFromPoint(
                box.left + 4,
                box.top + box.height / 2,
              );
              return hit !== null && element.contains(hit);
            }),
          ).toBe(true);
        }, Promise.resolve());
      };
      await expect(rows[0] ?? card).toBeVisible();
      await expectUncovered();
      const field = form.getByRole("textbox", {
        name: "Link existing pull request",
      });
      await field.scrollIntoViewIfNeeded();
      await expect(field).toBeInViewport();
      await field.fill(`${REPOSITORY}#13`);
      await form.getByRole("button", { name: "Link" }).click();
      await expect(field).toHaveValue("");
      await card.evaluate((element) => {
        element.scrollIntoView({ block: "start" });
      });
      await expectUncovered();
      await expectLayoutHolds(page);
      expect(watched.failed).toEqual([]);
      expect(watched.errors).toEqual([]);
    });

    test("navigates Summary, Timeline, and Code tabs by keyboard, opens overflow menu, and renders light and dark themes", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { sessionId, state } = await faked(page, "PR panel tabs");
      state.links.push(linkOf(sessionId, 12));
      const pane = await openPane(page, sessionId, "light");
      const card = pane.getByRole("article", { name: "Pull request #12" });
      await expect(card.getByText("Fix the build")).toBeVisible();
      const summaryTab = card.getByRole("tab", { name: "Summary" });
      await summaryTab.focus();
      await page.keyboard.press("ArrowRight");
      await expect(card.getByRole("tab", { name: "Timeline" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(
        card.getByRole("link", { name: /Open conversation on GitHub/u }),
      ).toHaveAttribute("href", addressOf(12));
      await page.keyboard.press("ArrowRight");
      await expect(card.getByRole("tab", { name: "Code" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(
        card.getByRole("heading", { name: "Session changes" }),
      ).toBeVisible();
      await page.keyboard.press("Home");
      await expect(summaryTab).toHaveAttribute("aria-selected", "true");
      await card.getByRole("button", { name: "Pull request actions" }).click();
      await expect(
        page.getByRole("menuitem", { name: "Copy gh pr checkout 12" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await card
        .getByRole("button", { name: "Copy gh pr checkout 12" })
        .click();
      await expect(card.getByText(/gh pr checkout 12\./u)).toBeVisible();
      await expectLayoutHolds(page);
      await shotOf(page, "pull-request-panel", "light");
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(page.locator("html")).toHaveClass(/dark/u);
      await expectLayoutHolds(page);
      await shotOf(page, "pull-request-panel", "dark");
      expect(watched.failed).toEqual([]);
      expect(watched.errors).toEqual([]);
    });

    test("previews, cancels, blocks expired offers, discards vanished targets, and reconciles lost replies across pane remount", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { fake, sessionId, state } = await faked(page, "Merge a PR");
      state.links.push(linkOf(sessionId, 12), linkOf(sessionId, 13));
      const droppedConfirms: string[] = [];
      let dropFirstConfirm = true;
      await page.route("**/panel/api/operations", async (route) => {
        const operation = operationOf(route);
        if (operation?.method === "pr.merge.confirm" && dropFirstConfirm) {
          dropFirstConfirm = false;
          const parameters = (operation.parameters ?? {}) as Json;
          droppedConfirms.push(String(parameters.commandId));
          state.merged.add(Number(parameters.number));
          await route.abort("failed");
          return;
        }
        await route.fallback();
      });
      const pane = await openPane(page, sessionId);
      const card = pane.getByRole("article", { name: "Pull request #12" });
      await expect(card.getByText("Fix the build")).toBeVisible();

      // Cancel leaves zero confirm calls; expiry includes exact seconds.
      await card.getByRole("button", { name: /^Merge$/u }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Merge example/app#12?");
      await expect(dialog).toContainText("main ← fix/panel at 1234567");
      await expect(dialog).toContainText(/Offer expires .+:\d{2}:\d{2} UTC\./u);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);

      // The page blocks an expired preview before sending pr.merge.confirm.
      state.expireNextMerge = true;
      await card.getByRole("button", { name: /^Merge$/u }).click();
      await dialog.getByRole("button", { name: "Merge (squash)" }).click();
      await expect(card.getByText(/merge preview expired/u)).toBeVisible();
      expect(
        fake.calls().filter(({ method }) => method === "pr.merge.confirm"),
      ).toHaveLength(0);

      // Removing the last link while the confirmation dialog is open invalidates it.
      await card.getByRole("button", { name: /^Merge$/u }).click();
      await expect(dialog).toContainText("Merge example/app#12?");
      state.links = [];
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await expect(dialog).toHaveCount(0);
      await expect(pane.getByText(/No pull request links/u)).toBeVisible();
      state.links = [linkOf(sessionId, 13)];
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
      });
      const card13 = pane.getByRole("article", { name: "Pull request #13" });
      await expect(card13.getByText("Tighten checks")).toBeVisible();

      // A lost confirm reply preserves pending reconciliation across pane close/reopen even when status reports Merged.
      await card13.getByRole("button", { name: /^Merge$/u }).click();
      await expect(dialog).toContainText("Merge example/app#13?");
      await dialog.getByRole("button", { name: "Merge (squash)" }).click();
      await expect(
        card13.getByRole("button", { name: "Check merge outcome" }),
      ).toBeVisible();
      expect(droppedConfirms).toHaveLength(1);
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await expect(card13.getByText("Merged", { exact: true })).toBeVisible();
      await expect(
        card13.getByRole("button", { name: /^Merge$/u }),
      ).toBeDisabled();

      // Close and reopen the Pull request pane: recovery persists and reconciles reusing exact commandId.
      // The tab's x is out of the accessibility tree and the tab order (Delete or Backspace on the tab does the same), so a pointer finds it by its title.
      await rightPanel(page).getByTitle("Close Pull request").click();
      await rightPanel(page)
        .getByRole("button", { name: "Open a pane" })
        .click();
      await page.getByRole("menuitem", { name: /^Pull request/u }).click();
      const reopened = pane.getByRole("article", { name: "Pull request #13" });
      await expect(reopened.getByText("Merged", { exact: true })).toBeVisible();
      const previewCountBefore = fake
        .calls()
        .filter(({ method }) => method === "pr.merge.preview").length;
      await reopened
        .getByRole("button", { name: "Check merge outcome" })
        .click();
      await expect(
        reopened.getByText(
          /Already merged: pull request #13 \(squash, abcdef1\)/u,
        ),
      ).toBeVisible();
      await expect(
        reopened.getByRole("button", { name: "Check merge outcome" }),
      ).toHaveCount(0);

      const previews = fake
        .calls()
        .filter(({ method }) => method === "pr.merge.preview");
      const confirms = fake
        .calls()
        .filter(({ method }) => method === "pr.merge.confirm");
      expect(previews).toHaveLength(previewCountBefore);
      expect(confirms).toHaveLength(1);
      expect(confirms[0]?.parameters.commandId).toBe(droppedConfirms[0]);
      expect(confirms[0]?.parameters.commandId).toBe(
        previews.at(-1)?.parameters.commandId,
      );
      expect(
        watched.errors.filter(
          (error) => !error.includes("Failed to load resource"),
        ),
      ).toEqual([]);
    });

    test("ships an unlinked Session from the Pull request pane and refreshes its links", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { sessionId, state } = await faked(page, "Ship from PR pane");
      const shipCalls: CodeHostCall[] = [];
      await page.route("**/panel/api/operations", async (route) => {
        const operation = operationOf(route);
        if (!operation?.method.startsWith("session.git.ship.")) {
          await route.fallback();
          return;
        }
        const parameters = (operation.parameters ?? {}) as Json;
        shipCalls.push({ method: operation.method, parameters });
        const commandId = String(parameters.commandId);
        if (operation.method === "session.git.ship.preview") {
          const validUntil = new Date(Date.now() + 60_000).toISOString();
          await answer(route, operation.messageId, {
            body: "",
            branch: "maia/ship-pane",
            commandId,
            deletions: 0,
            draft: false,
            files: [],
            headRevision: HEAD_SHA,
            inputDigest: "d".repeat(64),
            insertions: 1,
            method: "session.git.ship.preview",
            proof: "p".repeat(43),
            proposal: {
              by: "person",
              expiresAt: validUntil,
              itemId: "item_ship_15",
              requestDigest: "d".repeat(64),
            },
            pullRequest: { action: "create", base: "main" },
            push: {
              branch: "maia/ship-pane",
              commits: 1,
              repository: REPOSITORY,
            },
            sessionId,
            title: "Ship from PR pane",
            totalFiles: 1,
            tree: "c".repeat(40),
            validUntil,
          });
          return;
        }
        state.links.push(linkOf(sessionId, 15));
        await answer(route, operation.messageId, {
          branch: "maia/ship-pane",
          commandId,
          committed: true,
          delivery: "new",
          linkId: "prlink_e2e15",
          method: "session.git.ship.confirm",
          pullRequest: {
            action: "created",
            number: 15,
            url: addressOf(15),
          },
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "1",
            commandId,
            createdAt: AT,
            eventCursor: "3",
            method: "session.git.ship.confirm",
            receiptId: "receipt_ship_15",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: sessionId, type: "session" },
            updatedAt: AT,
          },
          repository: REPOSITORY,
          revision: HEAD_SHA,
          sessionId,
        });
      });
      const pane = await openPane(page, sessionId);
      await pane.getByRole("button", { name: "Ship session" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Ship maia/ship-pane?");
      await dialog.getByRole("button", { name: "Ship" }).click();
      await expect(
        pane.getByRole("article", { name: "Pull request #15" }),
      ).toBeVisible();
      await expect(
        pane.getByText(/Shipped: pull request #15 created/u),
      ).toBeVisible();
      expect(shipCalls.map(({ method }) => method)).toEqual([
        "session.git.ship.preview",
        "session.git.ship.confirm",
      ]);
      expect(shipCalls[1]?.parameters.commandId).toBe(
        shipCalls[0]?.parameters.commandId,
      );
      expect(watched.failed).toEqual([]);
      expect(watched.errors).toEqual([]);
    });
  },
);
