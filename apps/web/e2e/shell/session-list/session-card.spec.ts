import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import {
  type CodeHostCall,
  fakePullRequests,
} from "../../codex/faked/code-host.ts";
import { layNodeStatus } from "../../codex/faked/lay.ts";
import { nodeClientOf } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  projectUrl,
  rightPanel,
  showPanel,
  stackOf,
  type Theme,
  watchPage,
} from "../layout/shell.ts";

/**
 * A Session's card over its rows: a worktree Session on the seeded Node,
 * with its `pr.status` answers laid over the Node (the test Node runs no
 * `gh`, as in `pull-request.spec.ts`), and a stand-in host name laid over
 * `node.status`. Hover and keyboard focus open the card
 * on the desktop; a long press opens it on a touch screen.
 */
type Json = Record<string, unknown>;

const AT = "2026-12-01T10:00:00.000Z";
const HOST_NAME = "build-box";
const REPOSITORY = "example/app";

const linkOf = (sessionId: string, number: number): Json => ({
  allowedAuthors: [],
  createdAt: AT,
  linkId: `prlink_card${String(number)}`,
  number,
  repository: REPOSITORY,
  revision: "1",
  sessionId,
  updatedAt: AT,
  watching: false,
});

const statusOf = (
  sessionId: string,
  number: number,
  summary: {
    readonly draft: boolean;
    readonly state: string;
    readonly title: string;
  },
): Json => ({
  link: linkOf(sessionId, number),
  summary: {
    ...summary,
    observedAt: AT,
    updatedAt: AT,
    url: `https://github.com/${REPOSITORY}/pull/${String(number)}`,
  },
  wakes: { delivered: 0, skipped: 0 },
});

/** The faked Node's pull requests: three on the card's Session, none on any other. */
const answerOf =
  (sessionId: string) =>
  ({ parameters }: CodeHostCall): Json => ({
    sessionId: parameters.sessionId,
    statuses:
      parameters.sessionId === sessionId
        ? [
            statusOf(sessionId, 21, {
              draft: false,
              state: "open",
              title: "Show the card",
            }),
            statusOf(sessionId, 22, {
              draft: true,
              state: "open",
              title: "Try a long press",
            }),
            statusOf(sessionId, 20, {
              draft: false,
              state: "merged",
              title: "Read the Node",
            }),
          ]
        : [],
  });

/** A worktree Session on the Node, not started, and its pull requests faked over the page. */
const sessionWithPullRequests = async (page: Page, theme: Theme) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const key = `${test.info().project.name}_${theme}`;
  const title = `Card of ${key}`;
  const { session } = await client.createSession(
    {
      commandId: `command_web_card_${key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title,
      workspaceId: stack.seeded.workspaces.docs,
      worktree: { baseRef: "main" },
    },
    { messageId: `request_web_card_create_${key}` },
  );
  await fakePullRequests(page, answerOf(session.id));
  // The test Node's host is the machine the run is on: the card shows a stand-in name instead.
  await layNodeStatus(page, { hostName: HOST_NAME });
  return { sessionId: session.id, title };
};

const cardOf = (page: Page) => page.locator("[data-session-card]");

/** The card shows the Session's facts and pull requests, and no line it has no data for. */
const expectCard = async (page: Page, title: string) => {
  const card = cardOf(page);
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect(card.getByText(title, { exact: true })).toBeVisible();
  const fact = (name: string) => card.locator(`dt:text-is("${name}") + dd`);
  await expect(fact("Project")).toHaveText("Docs fixture");
  await expect(fact("Harness")).not.toBeEmpty();
  await expect(fact("Active")).not.toBeEmpty();
  // A browser tab names the Node by its host; the Session names no model, so that line stays off.
  await expect(fact("Node")).toHaveText(HOST_NAME);
  await expect(card.locator('dt:text-is("Model")')).toHaveCount(0);
  const prs = card.getByRole("list", { name: "Pull requests" });
  await expect(prs.getByRole("link")).toHaveCount(3);
  await expect(
    prs.getByRole("link", { name: /#21 Show the card/u }),
  ).toBeVisible();
  await expect(prs.getByRole("img", { name: "Open" })).toBeVisible();
  await expect(prs.getByRole("img", { name: "Draft" })).toBeVisible();
  await expect(prs.getByRole("img", { name: "Merged" })).toBeVisible();
  return card;
};

const shoot = async (page: Page, name: string) => {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { contentType: "image/png", path });
};

/**
 * The Session's row once it stops moving: the panel draws the Sessions alone
 * until the Project's Home arrives, then again inside it, and the faked pull
 * requests move the row from Ready to Ready for review. Each move makes a new
 * element: focus or a pointer on the old one goes with it.
 */
const panelRowOf = async (page: Page, sessionId: string, theme: Theme) => {
  await openIn(page, await projectUrl("docs"), { theme });
  await showPanel(page);
  await expect(
    rightPanel(page).getByRole("heading", { exact: true, name: "Home" }),
  ).toBeVisible();
  const row = rightPanel(page)
    .getByRole("region", { exact: true, name: "Ready for review" })
    .locator(`[data-session-id="${sessionId}"] [data-session-row]`);
  await expect(row).toBeVisible();
  return row;
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe("A Session's card", { tag: "@flow:session-card" }, () => {
  (["light", "dark"] as const).forEach((theme) => {
    test(`hovering a row shows the card and leaving hides it, in the ${theme} theme`, async ({
      page,
    }) => {
      test.skip(
        test.info().project.use.hasTouch === true,
        "A touch screen has no hover.",
      );
      const guards = watchPage(page);
      const { sessionId, title } = await sessionWithPullRequests(page, theme);
      const row = await panelRowOf(page, sessionId, theme);
      await row.hover();
      await expectCard(page, title);
      await expectLayoutHolds(page);
      await shoot(page, `session-card-panel-${theme}`);
      await page.mouse.move(2, 2);
      await expect(cardOf(page)).toHaveCount(0);

      // Workspace Home's row shows the same card.
      await openIn(page, await inProject("docs"), { theme });
      await page.locator(`[data-home-row="${sessionId}"]`).hover();
      await expectCard(page, title);
      await shoot(page, `session-card-home-${theme}`);
      expectQuiet(guards);
    });
  });

  test("keyboard focus on a row shows the card", async ({ page }) => {
    test.skip(
      test.info().project.use.hasTouch === true,
      "The keys run on the desktop.",
    );
    const guards = watchPage(page);
    const { sessionId, title } = await sessionWithPullRequests(page, "light");
    const row = await panelRowOf(page, sessionId, "light");
    // The arrows move between rows, as a person moves through the list: away from the row and back.
    await row.focus();
    const first = await rightPanel(page)
      .locator("[data-session-row]")
      .first()
      .evaluate(
        (element, id) =>
          element
            .closest("[data-session-id]")
            ?.getAttribute("data-session-id") === id,
        sessionId,
      );
    const [away, back] = first
      ? (["ArrowDown", "ArrowUp"] as const)
      : (["ArrowUp", "ArrowDown"] as const);
    await page.keyboard.press(away);
    await expect(row).not.toBeFocused();
    await page.keyboard.press(back);
    await expect(row).toBeFocused();
    await expectCard(page, title);
    await page.keyboard.press("Escape");
    await expect(cardOf(page)).toHaveCount(0);
    expectQuiet(guards);
  });

  test("a long press on a touch screen shows the card, not the row menu", async ({
    page,
  }) => {
    test.skip(
      test.info().project.use.hasTouch !== true,
      "A long press needs a touch screen.",
    );
    const guards = watchPage(page);
    const { sessionId, title } = await sessionWithPullRequests(page, "dark");
    const row = await panelRowOf(page, sessionId, "dark");
    // A touch screen's long press reaches the page as a context menu from a touch pointer.
    await row.evaluate((element) => {
      element.dispatchEvent(
        new PointerEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
        }),
      );
    });
    await expectCard(page, title);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expectLayoutHolds(page);
    await shoot(page, "session-card-touch-dark");
    expectQuiet(guards);
  });
});
