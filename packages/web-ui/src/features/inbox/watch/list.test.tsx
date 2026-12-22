import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { SessionLabels } from "../session-labels/index.js";
import {
  makeApproval,
  makeMustRead,
  makeProposalItem,
  makeQuestion,
  SESSION_ID,
} from "../testing/approval-fixtures.js";

import { ApprovalListView } from "./list.js";
import type { ApprovalsSnapshot, ApprovalsState } from "./use-approvals.js";

/** The markup as a person reads it: React's text separators removed. */
const text = (markup: string): string => markup.replaceAll("<!-- -->", "");

const ready = (
  items = [makeApproval(1)],
  rest: Partial<ApprovalsSnapshot> = {},
): ApprovalsState => ({
  status: "ready",
  value: { items, mustRead: [], proposals: [], truncated: false, ...rest },
});

const NO_NAMES: SessionLabels = new Map();

const listHtml = (
  state: ApprovalsState,
  selectedId?: string,
  labels: SessionLabels = NO_NAMES,
) =>
  text(
    renderToStaticMarkup(
      <ApprovalListView
        labels={labels}
        onSelect={vi.fn()}
        state={state}
        {...(selectedId === undefined ? {} : { selectedId })}
      />,
    ),
  );

describe("the Inbox list", () => {
  it("shows each request as a button with what it asks, its kind, state, who asked, where it runs and when", () => {
    const markup = listHtml(ready());
    expect(markup).toContain('<button class="inbox-row" type="button">');
    expect(markup).toContain("Command");
    expect(markup).toContain('data-state="pending"');
    expect(markup).toContain(">Waiting<");
    expect(markup).toContain("pnpm test --filter package-1");
    expect(markup).toContain("From session_inbox_one (claude-code)");
    expect(markup).toContain("Asked <time");
    expect(markup).toContain("2026-11-23 10:01 UTC");
    expect(markup).not.toContain("aria-current");
  });

  it("keeps the order the Node sent, newest first, in one list of requests waiting", () => {
    const markup = listHtml(
      ready([makeApproval(3), makeQuestion(2), makeApproval(1)]),
    );
    expect(markup).toContain('<ul aria-label="Requests waiting"');
    const order = [
      "package-3",
      "Which database should the migration run on?",
      "package-1",
    ].map((words) => markup.indexOf(words));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(markup).toContain(">Question<");
    expect(markup.match(/<li>/gu)).toHaveLength(3);
  });

  it("marks the open request", () => {
    const markup = listHtml(
      ready([makeApproval(2), makeApproval(1)]),
      makeApproval(2).approvalId,
    );
    expect(markup.match(/aria-current="true"/gu)).toHaveLength(1);
    expect(markup.indexOf("aria-current")).toBeLessThan(
      markup.indexOf("package-1"),
    );
  });

  it("names the Session that asked by its title when the Node gave one, and by its identifier when it did not", () => {
    const titled: SessionLabels = new Map([
      [SESSION_ID, { title: "Fix the flaky test" }],
    ]);
    const asked = ready([
      makeApproval(2),
      makeApproval(1, { sessionId: "session_other" }),
    ]);
    const markup = listHtml(asked, undefined, titled);
    expect(markup).toContain("From Fix the flaky test (claude-code)");
    expect(markup).toContain("From session_other (claude-code)");
  });
});

describe("the Inbox list that is empty, long or out of date", () => {
  it("says nothing waits, with no button", () => {
    const markup = listHtml(ready([]));
    expect(markup).toContain("Nothing waiting.");
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("<ul");
  });

  it("says the Node may hold more than it lists", () => {
    const markup = listHtml(ready([makeApproval(1)], { truncated: true }));
    expect(markup).toContain(
      "The Node may hold more requests or texts than this list shows.",
    );
    expect(listHtml(ready())).not.toContain("may hold more");
  });

  it.each([
    ["denied", "The Node refused the latest read"],
    ["offline", "The Node did not answer the latest read"],
    ["unavailable", "The Node no longer serves this list"],
  ] as const)(
    "keeps the rows and says the last read failed when a later read was %s",
    (stale, words) => {
      const markup = listHtml(ready([makeApproval(1)], { stale }));
      expect(markup).toContain("pnpm test --filter package-1");
      expect(markup).toContain(words);
      expect(markup).toContain('data-state="offline"');
    },
  );

  it.each([
    ["loading", "Loading requests"],
    ["unavailable", "The Node must serve approval.list."],
    ["denied", "Not allowed"],
    ["offline", "Node not answering"],
  ] as const)(
    "says why there is no list while it is %s, with no row",
    (status, words) => {
      const markup = listHtml({ status });
      expect(markup).toContain(words);
      expect(markup).not.toContain("<button");
    },
  );

  it("says a Node without approvals is not on this Node yet", () => {
    expect(listHtml({ status: "unavailable" })).toContain(
      "Not on this Node yet",
    );
  });
});

describe("the Inbox list of must-read texts (MUSTREAD-1)", () => {
  it("lists a must-read text beside the requests, newest first, with its title, who posted it and when (MUSTREAD-1)", () => {
    const markup = listHtml(
      ready([makeApproval(3), makeApproval(1)], {
        mustRead: [makeMustRead(2)],
      }),
    );
    const order = [
      "pnpm test --filter package-3",
      "Draft 2: release notes",
      "pnpm test --filter package-1",
    ].map((words) => markup.indexOf(words));
    expect(order).toEqual(order.toSorted((left, right) => left - right));
    expect(order).not.toContain(-1);
    expect(markup).toContain(">Must read<");
    expect(markup).toContain(">Unread<");
    expect(markup).toContain("From session_inbox_one<");
    expect(markup).toContain("Posted <time");
  });

  it("marks the open must-read text as the current row, and lists only texts as not empty", () => {
    const item = makeMustRead(2);
    const markup = listHtml(ready([], { mustRead: [item] }), item.itemId);
    expect(markup).toContain('aria-current="true"');
    expect(markup).not.toContain("Nothing waiting.");
  });

  it("keeps the requests and says the texts may be missing when inbox.list failed", () => {
    const markup = listHtml(ready([makeApproval(1)], { textsFault: "denied" }));
    expect(markup).toContain("pnpm test --filter package-1");
    expect(markup).toContain(
      "The Node did not list the texts to read or the proposals of bots, so some may be missing.",
    );
  });
});

describe("the Inbox list of bots' proposals (B4)", () => {
  it("lists a proposal beside the requests, newest first, with the bot that proposed it and when", () => {
    const markup = listHtml(
      ready([makeApproval(3), makeApproval(1)], {
        proposals: [makeProposalItem(2)],
      }),
    );
    const order = [
      "pnpm test --filter package-3",
      "An operation waits for your approval.",
      "pnpm test --filter package-1",
    ].map((words) => markup.indexOf(words));
    expect(order).toEqual(order.toSorted((left, right) => left - right));
    expect(order).not.toContain(-1);
    expect(markup).toContain(">Bot proposal<");
    expect(markup).toContain("From deploy-bot<");
    expect(markup).toContain("Proposed <time");
  });

  it("names a bot the Node no longer knows as a bot, and lists only proposals as not empty", () => {
    const { botName: _name, ...unnamed } = makeProposalItem(2);
    const markup = listHtml(
      ready([], { proposals: [unnamed] }),
      unnamed.itemId,
    );
    expect(markup).toContain("From A bot<");
    expect(markup).toContain('aria-current="true"');
    expect(markup).not.toContain("Nothing waiting.");
  });
});
