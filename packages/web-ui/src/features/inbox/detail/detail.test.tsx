import type { Approval } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SessionLabels } from "../session-labels/index.js";
import {
  decided,
  makeApproval,
  makeQuestion,
  SESSION_ID,
} from "../testing/approval-fixtures.js";

import { DetailView, ReadView } from "./detail.js";
import type { ApprovalState } from "./use-approval.js";

/** The markup as a person reads it: React's text separators removed. */
const text = (markup: string): string => markup.replaceAll("<!-- -->", "");

const NO_NAMES: SessionLabels = new Map();

const named: SessionLabels = new Map([
  [SESSION_ID, { agent: "reviewer", title: "Fix the flaky test" }],
]);

const view = (approval: Approval, labels: SessionLabels = NO_NAMES) =>
  text(
    renderToStaticMarkup(
      <DetailView approval={approval} labels={labels}>
        <p>controls</p>
      </DetailView>,
    ),
  );

describe("a request's detail while it waits", () => {
  it("shows its kind under a heading that can take focus, its state, and the text a person decides on", () => {
    const markup = view(makeApproval(1));
    expect(markup).toContain('<h2 tabindex="-1">Command</h2>');
    expect(markup).toContain('data-state="pending"');
    expect(markup).toContain(">Waiting<");
    expect(markup).toContain("<h3>What it asks</h3>");
    expect(markup).toContain(
      '<pre class="inbox-request">pnpm test --filter package-1</pre>',
    );
  });

  it("shows who asked, where it runs, when it was asked and when it expires", () => {
    const markup = view(makeApproval(1));
    expect(markup).toContain("<dt>From</dt><dd>session_inbox_one</dd>");
    expect(markup).toContain("<dt>Runs on</dt><dd>claude-code</dd>");
    expect(markup).toContain("<dt>Asked</dt>");
    expect(markup).toContain("2026-11-23 10:01 UTC");
    expect(markup).toContain("<dt>Expires</dt>");
    expect(markup).toContain("2026-11-23 11:00 UTC");
  });

  it("names the Session by its title and its Agent when the Node gave them", () => {
    const markup = view(makeApproval(1), named);
    expect(markup).toContain("<dt>From</dt><dd>Fix the flaky test</dd>");
    expect(markup).toContain("<dt>Agent</dt><dd>reviewer</dd>");
    expect(view(makeApproval(1))).not.toContain("<dt>Agent</dt>");
  });

  it.each([
    [makeApproval(1, { kind: "file_change" }), "File change"],
    [makeApproval(1, { kind: "tool" }), "Tool call"],
    [makeQuestion(1), "Question"],
  ])("words the kind of %#", (approval, words) => {
    expect(view(approval)).toContain(`>${words}</h2>`);
  });
});

describe("the approval card in a request's detail", () => {
  it("says it waits for approval, or for an answer to a question", () => {
    expect(view(makeApproval(1))).toContain(
      '<p class="inbox-waiting">Waiting for approval</p>',
    );
    expect(view(makeQuestion(1))).toContain(
      '<p class="inbox-waiting">Waiting for your answer</p>',
    );
    expect(view(decided(makeApproval(1), "approved"))).not.toContain(
      "inbox-waiting",
    );
  });

  it("shows the first line of the rule that asked as one muted line, and none without a rule", () => {
    const markup = view(
      makeApproval(1, {
        reason: "  Runs outside the worktree.\nIt writes to /tmp.",
      }),
    );
    expect(markup).toContain(
      '<p class="inbox-risk" data-risk-note="" title="Runs outside the worktree.">Runs outside the worktree.</p>',
    );
    expect(view(makeApproval(1))).not.toContain("data-risk-note");
    expect(view(makeApproval(1, { reason: "  " }))).not.toContain(
      "data-risk-note",
    );
  });

  it("says why the person is asked: the agent, the kind of request and the whole rule", () => {
    const markup = view(
      makeApproval(1, {
        reason: "Runs outside the worktree.\nIt writes to /tmp.",
      }),
    );
    expect(markup).toContain(
      '<details class="inbox-why"><summary>Why am I being asked this?</summary><p>claude-code asks to run a command.</p>',
    );
    expect(markup).toContain(
      '<p class="inbox-why-rule">The rule that asked: Runs outside the worktree.\nIt writes to /tmp.</p>',
    );
    expect(view(makeApproval(1))).toContain(
      "The Node named no rule for this request.",
    );
    expect(view(makeApproval(1, { kind: "file_change" }))).toContain(
      "claude-code asks to change files.",
    );
    expect(view(makeQuestion(1))).toContain("claude-code asks you a question.");
  });

  it("no longer lists the rule among the facts: the disclosure holds it", () => {
    expect(
      view(makeApproval(1, { reason: "Needs the test run." })),
    ).not.toContain("<dt>Worker");
  });
});

describe("a request's outcome in its detail", () => {
  it("shows what a person did with a request that is no longer waiting", () => {
    const markup = view(
      decided(makeApproval(1), "denied", { reason: "Too broad." }),
    );
    expect(markup).toContain('data-state="denied"');
    expect(markup).toContain("<dt>Outcome</dt><dd>Denied</dd>");
    expect(markup).toContain("<dt>Decided by</dt><dd>actor_person</dd>");
    expect(markup).toContain("<dt>Decided</dt>");
    expect(markup).toContain("2026-11-23 10:04 UTC");
    expect(markup).toContain("<dt>Reason</dt><dd>Too broad.</dd>");
    expect(markup).not.toContain("<dt>Answer</dt>");
    expect(markup).not.toContain("<dt>Applies to</dt>");
  });

  it("shows the answer to a question and what an approval for the Session covers", () => {
    expect(
      view(
        decided(makeQuestion(1), "answered", {
          answer: "Use the local database",
        }),
      ),
    ).toContain("<dt>Answer</dt><dd>Use the local database</dd>");
    expect(
      view(decided(makeApproval(1), "approved", { forSession: true })),
    ).toContain("<dt>Applies to</dt><dd>The rest of this Session</dd>");
  });

  it("says the Node decided a request that expired", () => {
    const markup = view(
      decided(makeApproval(1), "expired", { actorId: "node" }),
    );
    expect(markup).toContain("<dt>Outcome</dt><dd>Expired</dd>");
    expect(markup).toContain("<dt>Decided by</dt><dd>The Node</dd>");
  });

  it("shows no outcome for a request still waiting, and the controls it is given", () => {
    const markup = view(makeApproval(1));
    expect(markup).not.toContain("Outcome");
    expect(markup).toContain("<p>controls</p>");
  });
});

const readHtml = (state: ApprovalState) =>
  text(
    renderToStaticMarkup(
      <ReadView state={state}>
        {(approval) => <p>read {approval.approvalId}</p>}
      </ReadView>,
    ),
  );

describe("the read of one request, as a screen shows it", () => {
  it("shows the request when the Node holds it", () => {
    expect(readHtml({ status: "ready", value: makeApproval(1) })).toContain(
      `read ${makeApproval(1).approvalId}`,
    );
  });

  it.each([
    [{ status: "loading" }, "Loading request"],
    [{ status: "not_found" }, "The Node holds no such request any more."],
    [{ status: "unavailable" }, "The Node must serve approval.show."],
    [{ status: "denied" }, "Not allowed"],
    [{ status: "offline" }, "Node not answering"],
  ] as const)("says why there is no request for %j", (state, words) => {
    const markup = readHtml(state);
    expect(markup).toContain(words);
    expect(markup).not.toContain("read approval_");
  });

  it("titles a request the Node does not hold Not found, as a notice that is read out", () => {
    const markup = readHtml({ status: "not_found" });
    expect(markup).toContain('data-state="not_found"');
    expect(markup).toContain('role="status"');
    expect(markup).toContain(">Not found<");
  });
});
