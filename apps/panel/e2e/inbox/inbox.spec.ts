import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { type Harness, startHarness, watchPage } from "../test-node/harness.js";
import { overrideMethod, refuseMethod } from "../test-node/relay.js";
import { SEEDED } from "../test-node/seed/seed.js";
import {
  ASKS,
  CHANGED_DIGEST,
  fakeInbox,
  fakeMustRead,
  fakeProposal,
  MUST_READ,
  OPTIONS,
  PROPOSAL,
  PROPOSED_INPUT,
  requestOf,
  REQUESTS,
  requestsOf,
} from "../test-node/seed/seed-inbox.js";
import {
  codingSession,
  sessionPlaceOf,
} from "../test-node/seed/seed-sessions.js";

const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".artifacts",
  "app-2-4d",
);

/** The Inbox reads the Node again every 10 seconds; a request a worker raises must show within 15. */
const ARRIVES_WITHIN = 15_000;

const COMMAND_ID = /^command_[0-9a-f]{32}$/u;

const commandIdOf = (answer: unknown): unknown =>
  typeof answer === "object" && answer !== null
    ? Reflect.get(answer, "commandId")
    : undefined;

const run: { errors: string[]; harness?: Harness } = { errors: [] };

const harnessOf = (): Harness => {
  if (run.harness === undefined)
    throw new Error("The test Node did not start.");
  return run.harness;
};

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name });

const openNavigation = async (page: Page) => {
  const menu = page.getByRole("button", { name: "Menu" });
  const collapsed =
    (await menu.isVisible()) &&
    (await menu.getAttribute("aria-expanded")) === "false";
  if (collapsed) await menu.click();
};

const goTo = async (page: Page, link: string) => {
  await openNavigation(page);
  await page.getByRole("link", { exact: true, name: link }).click();
  await expect(heading(page, link)).toBeVisible();
};

const expectNoViolations = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map(
      ({ id, nodes }) =>
        `${id}: ${nodes.map(({ target }) => String(target)).join(" | ")}`,
    ),
  ).toEqual([]);
};

const screenshot = async (page: Page, name: string, project: string) => {
  await page.screenshot({
    fullPage: true,
    path: join(SHOTS, `${name}-${project}.png`),
  });
};

const placeOf = () => sessionPlaceOf(harnessOf().node.client, SEEDED.project);

/** The faked Session that asked every request, as `session.show` names it. */
const askerOf = async () => codingSession(await placeOf());

/**
 * A faked Node that holds the first `count` of the four requests, served to the
 * page. Without `answers` the Node answers the screen's reads and the real
 * Node takes its answers.
 */
const serveInbox = async (
  page: Page,
  { answers = true, count = 4 }: { answers?: boolean; count?: number } = {},
) => {
  const place = await placeOf();
  const node = fakeInbox(requestsOf(place).slice(0, count), await askerOf());
  await (answers ? node.serve(page) : node.serveReads(page));
  return { node, place };
};

const openInbox = async (page: Page) => {
  await page.goto(harnessOf().site.origin);
  await expect(heading(page, "Agents")).toBeVisible();
  await goTo(page, "Inbox");
};

const requestList = (page: Page) =>
  page.getByRole("list", { name: "Requests waiting" });

/** The region of the open request, and what the screen said of the last answer. */
const detailOf = (page: Page) =>
  page.getByRole("region", { exact: true, name: "Request" });

const statusOf = (page: Page) => detailOf(page).getByRole("status");

const openRequest = async (page: Page, asks: string) => {
  await requestList(page)
    .getByRole("button", { name: new RegExp(asks.replaceAll(".", "\\."), "u") })
    .click();
  await expect(detailOf(page).getByText(asks, { exact: true })).toBeVisible();
};

/**
 * On a narrow page the open request replaces the list: go back to it, and say
 * whether there was a way back to take. On a wide page the list stays beside
 * the request.
 */
const backToInbox = async (page: Page): Promise<boolean> => {
  const back = page.getByRole("button", { name: "Back to Inbox" });
  const narrow = await back.isVisible();
  if (narrow) await back.click();
  return narrow;
};

const approve = (page: Page) =>
  detailOf(page).getByRole("button", { exact: true, name: "Approve" });

const deny = (page: Page) =>
  detailOf(page).getByRole("button", { exact: true, name: "Decline" });

/** The region of the open bot's proposal. */
const proposalOf = (page: Page) =>
  page.getByRole("region", { exact: true, name: "Proposal" });

const openProposal = async (page: Page) => {
  await requestList(page)
    .getByRole("button", { name: /Bot proposal/u })
    .click();
  await expect(
    proposalOf(page).getByRole("heading", { level: 2, name: "Bot proposal" }),
  ).toBeFocused();
};

const decideProposal = (page: Page, name: "Approve" | "Decline") =>
  proposalOf(page).getByRole("button", { exact: true, name }).click();

const TITLE = "Fix the flaky panel test";

test.describe("the Inbox screen on a test Node", () => {
  test.beforeAll(async () => {
    run.harness = await startHarness();
  });

  test.afterAll(async () => {
    await run.harness?.stop();
  });

  test.beforeEach(async ({ page }) => {
    run.errors = await watchPage(page, harnessOf());
  });

  test.afterEach(() => {
    expect(run.errors, "console errors").toEqual([]);
  });

  test("says nothing waits on a Node that holds no request", async ({
    page,
  }, testInfo) => {
    await openInbox(page);
    await expect(page.getByText("Nothing waiting.")).toBeVisible();
    await expect(requestList(page)).toHaveCount(0);
    await expectNoViolations(page);
    await screenshot(page, "inbox-empty", testInfo.project.name);
  });

  test("lists the requests newest first, who asked and when, and opens one", async ({
    page,
  }, testInfo) => {
    await serveInbox(page);
    await openInbox(page);

    const rows = requestList(page).getByRole("listitem");
    await expect(rows).toHaveCount(4);
    await expect(rows).toContainText([
      ASKS.push,
      ASKS.question,
      ASKS.edit,
      ASKS.tests,
    ]);
    await expect(rows.first()).toContainText(`From ${TITLE} (claude-code)`);
    await expect(rows.first()).toContainText("Waiting");
    await expect(rows.first()).toContainText("2026-11-23 08:04 UTC");
    await expect(rows.nth(1)).toContainText("Question");
    await expect(rows.nth(2)).toContainText("File change");
    await expectNoViolations(page);
    await screenshot(page, "inbox-list", testInfo.project.name);

    await openRequest(page, ASKS.tests);
    const detail = detailOf(page);
    await expect(
      detail.getByRole("heading", { level: 2, name: "Command" }),
    ).toBeFocused();
    await expect(detail).toContainText("Waiting");
    await expect(detail).toContainText(/From\s*Fix the flaky panel test/u);
    await expect(detail).toContainText(/Runs on\s*claude-code/u);
    await expect(detail).toContainText(/Asked\s*2026-11-23 08:01 UTC/u);
    await expect(detail).toContainText(/Expires\s*2026-11-23 09:00 UTC/u);
    await expect(
      detail.getByRole("heading", { level: 3, name: "What it asks" }),
    ).toBeVisible();
    await expect(detail.getByText("Waiting for approval")).toBeVisible();
    await expect(detail.locator("[data-risk-note]")).toHaveText(
      "Run the panel tests after the fix.",
    );
    await detail.getByText("Why am I being asked this?").click();
    await expect(
      detail.getByText("claude-code asks to run a command."),
    ).toBeVisible();
    await expect(
      detail.getByText(
        "The rule that asked: Run the panel tests after the fix.",
      ),
    ).toBeVisible();
    await expect(approve(page)).toBeEnabled();
    await expect(
      detail.getByRole("button", { name: "Approve for this Session" }),
    ).toBeEnabled();
    await expect(deny(page)).toBeEnabled();
    await expectNoViolations(page);
    await screenshot(page, "inbox-detail", testInfo.project.name);

    const wentBack = await backToInbox(page);
    await expect(rows).toHaveCount(4);
    if (wentBack)
      await expect(
        requestList(page).getByRole("button", { name: /pnpm --filter/u }),
      ).toBeFocused();
  });

  test("lists a must-read text beside the requests, shows it and marks it read (MUSTREAD-1)", async ({
    page,
  }, testInfo) => {
    await serveInbox(page);
    const mustRead = fakeMustRead();
    await mustRead.serve(page);
    await openInbox(page);

    const rows = requestList(page).getByRole("listitem");
    await expect(rows).toHaveCount(5);
    await expect(rows).toContainText([
      ASKS.push,
      ASKS.question,
      MUST_READ.title,
      ASKS.edit,
      ASKS.tests,
    ]);
    await expect(rows.nth(2)).toContainText("Must read");
    await expect(rows.nth(2)).toContainText(`From ${TITLE}`);
    await expect(rows.nth(2)).toContainText("2026-11-23 08:02 UTC");
    await expectNoViolations(page);
    await screenshot(page, "inbox-must-read-list", testInfo.project.name);

    await requestList(page)
      .getByRole("button", { name: new RegExp(MUST_READ.title, "u") })
      .click();
    const detail = page.getByRole("region", { exact: true, name: "Must read" });
    await expect(
      detail.getByRole("heading", { level: 2, name: MUST_READ.title }),
    ).toBeFocused();
    await expect(detail).toContainText(/From\s*Fix the flaky panel test/u);
    const text = detail.getByRole("region", { name: "The text to read" });
    await expect(
      text.getByRole("heading", { level: 3, name: "Release notes" }),
    ).toBeVisible();
    await expect(text.getByRole("listitem")).toHaveText(
      "The panel lists must-read texts.",
    );
    await expect(text).not.toContainText("# Release notes");
    await expectNoViolations(page);
    await screenshot(page, "inbox-must-read-detail", testInfo.project.name);

    await detail
      .getByRole("button", { exact: true, name: "Mark read" })
      .click();
    await expect(detail.getByRole("status")).toHaveText(
      "Marked read. The Inbox no longer lists it.",
    );
    expect(mustRead.settles).toEqual([
      {
        commandId: expect.stringMatching(COMMAND_ID),
        expectedRevision: "1",
        itemId: MUST_READ.itemId,
      },
    ]);
    await backToInbox(page);
    await expect(rows).toHaveCount(4);
    await expect(requestList(page)).not.toContainText(MUST_READ.title);
  });

  test("lists a bot's proposal with the bot's name, shows its operation and input, and approves it (B4)", async ({
    page,
  }, testInfo) => {
    const proposal = fakeProposal();
    await proposal.serve(page);
    await openInbox(page);

    const row = requestList(page).getByRole("listitem");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Bot proposal");
    await expect(row).toContainText(`From ${PROPOSAL.bot}`);
    await expect(row).toContainText("2026-11-23 08:05 UTC");
    await expectNoViolations(page);
    await screenshot(page, "inbox-proposal-list", testInfo.project.name);

    await openProposal(page);
    const detail = proposalOf(page);
    await expect(detail).toContainText(
      new RegExp(`From\\s*${PROPOSAL.bot}`, "u"),
    );
    await expect(detail).toContainText(/Targets\s*session /u);
    await expect(detail).toContainText(/Expires\s*2026-11-23 09:00 UTC/u);
    await expect(detail.getByText("Waiting for approval")).toBeVisible();
    await expect(detail.getByLabel("Operation")).toHaveText(PROPOSAL.operation);
    await expect(detail.getByLabel("Input")).toHaveText(
      JSON.stringify(PROPOSED_INPUT, undefined, 2),
    );
    await detail.getByText("Why am I being asked this?").click();
    await expect(
      detail.getByText(
        `${PROPOSAL.bot} asks to run an operation on this Node.`,
      ),
    ).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "inbox-proposal-detail", testInfo.project.name);

    await decideProposal(page, "Approve");
    await expect(detail.getByRole("status")).toHaveText("Approved.");
    await expect(detail).toContainText(/Outcome\s*Approved/u);
    await expect(
      detail.getByRole("button", { exact: true, name: "Approve" }),
    ).toHaveCount(0);
    expect(proposal.answers).toEqual([
      {
        commandId: expect.stringMatching(COMMAND_ID),
        decision: "approve",
        itemId: PROPOSAL.itemId,
        requestDigest: PROPOSAL.digest,
      },
    ]);
    await expectNoViolations(page);
    await screenshot(page, "inbox-proposal-approved", testInfo.project.name);

    await backToInbox(page);
    await expect(page.getByText("Nothing waiting.")).toBeVisible();
  });

  test("declines a bot's proposal with a reason the bot reads back, and the list drops it (B4)", async ({
    page,
  }, testInfo) => {
    const proposal = fakeProposal();
    await proposal.serve(page);
    await openInbox(page);
    await openProposal(page);
    await proposalOf(page)
      .getByLabel("Reason for declining (optional)")
      .fill("  Not now: the docs stay.  ");
    await decideProposal(page, "Decline");

    const detail = proposalOf(page);
    await expect(detail.getByRole("status")).toHaveText("Denied.");
    await expect(detail).toContainText(/Outcome\s*Denied/u);
    await expect(detail).toContainText(/Decided by\s*You/u);
    await expect(detail).toContainText(/Reason\s*Not now: the docs stay\./u);
    expect(proposal.answers).toEqual([
      {
        commandId: expect.stringMatching(COMMAND_ID),
        decision: "deny",
        itemId: PROPOSAL.itemId,
        reason: "Not now: the docs stay.",
        requestDigest: PROPOSAL.digest,
      },
    ]);
    await expectNoViolations(page);
    await screenshot(page, "inbox-proposal-declined", testInfo.project.name);
    await backToInbox(page);
    await expect(requestList(page)).toHaveCount(0);
  });

  test("shows in words that the Node refused a decision on a proposal that expired, and reads it again (B4)", async ({
    page,
  }, testInfo) => {
    const proposal = fakeProposal();
    await proposal.serve(page);
    await openInbox(page);
    await openProposal(page);
    proposal.expire();
    await decideProposal(page, "Approve");

    const detail = proposalOf(page);
    await expect(detail.getByRole("status")).toHaveText(
      "This proposal expired, so your decision was not recorded. Ask the bot to propose it again.",
    );
    await expect(detail.locator(".inbox-state")).toHaveText("Expired");
    await expect(
      detail.getByRole("button", { exact: true, name: "Approve" }),
    ).toHaveCount(0);
    expect(proposal.answers).toHaveLength(1);
    await expectNoViolations(page);
    await screenshot(page, "inbox-proposal-refused", testInfo.project.name);
  });

  test("offers approving for the Session only where the worker offered it", async ({
    page,
  }) => {
    await serveInbox(page);
    await openInbox(page);
    await openRequest(page, ASKS.edit);
    await expect(approve(page)).toBeVisible();
    await expect(
      detailOf(page).getByRole("button", { name: "Approve for this Session" }),
    ).toHaveCount(0);
  });

  test("approves one request: the answer carries its digest and a command ID, and the list drops it", async ({
    page,
  }, testInfo) => {
    const { node, place } = await serveInbox(page);
    await openInbox(page);
    await openRequest(page, ASKS.tests);
    await approve(page).click();

    await expect(statusOf(page)).toHaveText("Approved.");
    const detail = detailOf(page);
    await expect(detail).toContainText(/Outcome\s*Approved/u);
    await expect(detail).toContainText(/Decided by\s*You/u);
    await expect(detail.getByRole("button")).toHaveCount(0);
    expect(node.answers).toHaveLength(1);
    expect(node.answers[0]).toMatchObject({
      approvalId: REQUESTS.tests,
      decision: "approve",
      requestDigest: requestOf(place, REQUESTS.tests).requestDigest,
    });
    expect(node.answers[0]).toHaveProperty(
      "commandId",
      expect.stringMatching(COMMAND_ID),
    );
    expect(node.answers[0]).not.toHaveProperty("reason");
    await expectNoViolations(page);
    await screenshot(page, "inbox-approved", testInfo.project.name);

    await backToInbox(page);
    await expect(requestList(page).getByRole("listitem")).toHaveCount(3);
    await expect(requestList(page)).not.toContainText(ASKS.tests);
  });

  test("approves a request for the whole Session and says what that covers", async ({
    page,
  }) => {
    const { node } = await serveInbox(page);
    await openInbox(page);
    await openRequest(page, ASKS.tests);
    await detailOf(page)
      .getByRole("button", { name: "Approve for this Session" })
      .click();
    await expect(statusOf(page)).toHaveText("Approved.");
    await expect(detailOf(page)).toContainText(
      /Applies to\s*The rest of this Session/u,
    );
    expect(node.answers[0]).toMatchObject({ decision: "approve_for_session" });
  });

  test("denies one request with the reason a person wrote", async ({
    page,
  }, testInfo) => {
    const { node } = await serveInbox(page);
    await openInbox(page);
    await openRequest(page, ASKS.push);
    await detailOf(page)
      .getByLabel("Reason for declining (optional)")
      .fill("Not before the review.");
    await deny(page).click();

    await expect(statusOf(page)).toHaveText("Denied.");
    const detail = detailOf(page);
    await expect(detail).toContainText(/Outcome\s*Denied/u);
    await expect(detail).toContainText(/Reason\s*Not before the review\./u);
    expect(node.answers).toHaveLength(1);
    expect(node.answers[0]).toMatchObject({
      approvalId: REQUESTS.push,
      decision: "deny",
      reason: "Not before the review.",
    });
    await expectNoViolations(page);
    await screenshot(page, "inbox-denied", testInfo.project.name);

    await backToInbox(page);
    await expect(requestList(page)).not.toContainText(ASKS.push);
  });

  test("answers a question with the label of the option a person chose", async ({
    page,
  }) => {
    const { node } = await serveInbox(page);
    await openInbox(page);
    await openRequest(page, ASKS.question);
    const send = detailOf(page).getByRole("button", { name: "Send answer" });
    await expect(send).toBeDisabled();
    await expect(
      detailOf(page).getByRole("button", { name: "Approve" }),
    ).toHaveCount(0);
    await detailOf(page).getByRole("radio", { name: OPTIONS.local }).check();
    await expect(send).toBeEnabled();
    await expectNoViolations(page);
    await send.click();

    await expect(statusOf(page)).toHaveText("Answered.");
    await expect(detailOf(page)).toContainText(
      new RegExp(`Answer\\s*${OPTIONS.local}`, "u"),
    );
    expect(node.answers[0]).toMatchObject({
      answer: OPTIONS.local,
      approvalId: REQUESTS.question,
      decision: "answer",
    });
    expect(node.answers[0]).not.toHaveProperty("reason");
  });

  test("shows in words that the Node refused an answer to a request settled while it was open, and reads it again", async ({
    page,
  }, testInfo) => {
    const { node } = await serveInbox(page);
    await openInbox(page);
    await openRequest(page, ASKS.edit);
    node.settleElsewhere(REQUESTS.edit);
    await approve(page).click();

    await expect(statusOf(page)).toHaveText(
      "This request was already answered or closed, so your answer was not recorded. It is read again below.",
    );
    const detail = detailOf(page);
    await expect(detail).toContainText(/Outcome\s*Denied/u);
    await expect(detail).toContainText(/Decided by\s*actor_other_person/u);
    await expect(detail.getByRole("button")).toHaveCount(0);
    expect(node.answers).toHaveLength(1);
    await expectNoViolations(page);
    await screenshot(page, "inbox-refused", testInfo.project.name);
  });

  test("shows in words that a request changed under the person, and answers the new text", async ({
    page,
  }) => {
    const { node } = await serveInbox(page);
    await openInbox(page);
    await openRequest(page, ASKS.push);
    const changed = "git push --force origin main";
    node.rewrite(REQUESTS.push, changed);
    await deny(page).click();

    await expect(statusOf(page)).toHaveText(
      "This request is no longer the one you read, so your answer was not recorded. It is read again below.",
    );
    await expect(
      detailOf(page).getByText(changed, { exact: true }),
    ).toBeVisible();
    await expect(deny(page)).toBeEnabled();
    await deny(page).click();

    await expect(statusOf(page)).toHaveText("Denied.");
    expect(node.answers).toHaveLength(2);
    expect(node.answers[0]).toHaveProperty("decision", "deny");
    expect(node.answers[1]).toMatchObject({
      decision: "deny",
      requestDigest: CHANGED_DIGEST,
    });
  });

  test("keeps one command ID when the Node did not answer, and says the Node recorded it once", async ({
    page,
  }) => {
    const { node } = await serveInbox(page);
    await openInbox(page);
    await openRequest(page, ASKS.tests);
    node.loseNextReply();
    await approve(page).click();

    await expect(statusOf(page)).toContainText("may or may not be recorded");
    await expect(approve(page)).toBeEnabled();
    const retry = detailOf(page).getByRole("button", { name: "Retry answer" });
    await expect(retry).toBeVisible();
    await retry.click();

    await expect(statusOf(page)).toHaveText(
      "Approved. The Node had already recorded this answer.",
    );
    expect(node.answers).toHaveLength(2);
    expect(node.answers[0]).toHaveProperty("commandId");
    expect(node.answers[1]).toMatchObject({
      commandId: commandIdOf(node.answers[0]),
    });
    run.errors = run.errors.filter((text) => !text.includes("net::ERR_FAILED"));
  });

  test("sends an answer the real Node accepts as a well-formed request", async ({
    page,
  }) => {
    await serveInbox(page, { answers: false });
    await openInbox(page);
    await openRequest(page, ASKS.tests);
    await approve(page).click();
    await expect(statusOf(page)).toHaveText(
      "This request is gone or has changed on the Node, so your answer was not recorded. It is read again below.",
    );
  });

  test("shows a request the Node no longer holds as not found", async ({
    page,
  }) => {
    await serveInbox(page);
    await refuseMethod(page, "approval.show", "resource_not_found");
    await openInbox(page);
    await requestList(page).getByRole("button").first().click();
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "The Node holds no such request any more." }),
    ).toBeVisible();
    await expect(page.getByText("Not found", { exact: true })).toBeVisible();
    await expectNoViolations(page);
  });

  test("shows a request a worker raised while the screen was open, at the next read", async ({
    page,
  }) => {
    const { node, place } = await serveInbox(page, { count: 1 });
    await openInbox(page);
    await expect(requestList(page).getByRole("listitem")).toHaveCount(1);
    node.arrive(requestOf(place, REQUESTS.push));
    await expect(requestList(page).getByRole("listitem")).toHaveCount(2, {
      timeout: ARRIVES_WITHIN,
    });
    await expect(requestList(page).getByRole("listitem").first()).toContainText(
      ASKS.push,
    );
  });

  [
    {
      code: "unsupported_method",
      text: "The Node must serve approval.list.",
      title: "Not on this Node yet",
    },
    {
      code: "role_denied",
      text: "This session may not read this list from the Node.",
      title: "Not allowed",
    },
  ].forEach(({ code, text, title }) => {
    test(`says why there is no list when the Node refuses it as ${code}`, async ({
      page,
    }, testInfo) => {
      await refuseMethod(page, "approval.list", code);
      await openInbox(page);
      const notice = page.getByRole("status").filter({ hasText: title });
      await expect(notice).toContainText(text);
      await expect(requestList(page)).toHaveCount(0);
      await expectNoViolations(page);
      await screenshot(page, `inbox-${code}`, testInfo.project.name);
    });
  });

  test("says the Node is not answering when it does not answer the list", async ({
    page,
  }) => {
    await overrideMethod(page, "approval.list", () => ({ silence: true }));
    await openInbox(page);
    await expect(
      page.getByRole("status").filter({ hasText: "Node not answering" }),
    ).toBeVisible();
    await expect(requestList(page)).toHaveCount(0);
    run.errors = run.errors.filter((text) => !text.includes("net::ERR_FAILED"));
  });
});
