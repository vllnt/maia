import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  ApprovalCard,
  type ApprovalCardProps,
  approvalChoicesOf,
  askedLineOf,
  riskNoteOf,
} from "./approval-card";
import { askOf } from "./request";
import { settledLineOf } from "./settled";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const RULE =
  "Commands that push to a remote need a person.\nThe Project guard names git push.";

const markup = (props: Partial<ApprovalCardProps> = {}) =>
  renderToStaticMarkup(
    <ApprovalCard
      asker="Claude Code"
      detail={RULE}
      forSession
      onReply={ignore}
      requestKind="command"
      summary="git push origin main"
      {...props}
    />,
  );

describe("ApprovalCard", () => {
  it("shows the label, the exact command in monospace and the rule's first line as the risk note", () => {
    const html = markup();
    expect(html).toContain("Waiting for approval");
    expect(html).toMatch(
      /<pre aria-label="Request" class="[^"]*font-mono[^"]*">git push origin main<\/pre>/u,
    );
    expect(html).toMatch(
      /data-risk-note="" title="Commands that push to a remote need a person\.">Commands that push to a remote need a person\.<\/p>/u,
    );
  });

  it("offers Approve first, Always only when the executor offers it, and Decline, numbered in order", () => {
    expect(
      approvalChoicesOf(true).map(({ label, reply }) => [label, reply]),
    ).toStrictEqual([
      ["Approve", { forSession: false, kind: "approve" }],
      ["Always in this Session", { forSession: true, kind: "approve" }],
      ["Decline", { kind: "deny" }],
    ]);
    expect(approvalChoicesOf(false).map(({ label }) => label)).toStrictEqual([
      "Approve",
      "Decline",
    ]);
    const html = markup({ forSession: false });
    expect(html).not.toContain("Always in this Session");
    expect(html).toMatch(/Decline<span aria-hidden="true"[^>]*>2<\/span>/u);
    expect(approvalChoicesOf(false, "Deny").at(-1)?.label).toBe("Deny");
  });

  it("says why the person is asked: the whole rule, who asks and what kind of request", () => {
    const html = markup();
    expect(html).toContain("<summary");
    expect(html).toContain("Why am I being asked this?");
    expect(html).toContain("Claude Code asks to run a command.");
    expect(html).toContain("The rule that fired: Commands that push");
    expect(html).toContain("The Project guard names git push.");
  });

  it("shows an operation's input and no risk note without a rule", () => {
    const html = markup({
      detail: undefined,
      input: '{\n  "title": "Ship"\n}',
      requestKind: "operation",
    });
    expect(html).toMatch(/<pre aria-label="Input"[^>]*>\{/u);
    expect(html).not.toContain("data-risk-note");
    expect(html).toContain("The Node named no rule for this request.");
  });
});

describe("riskNoteOf and askedLineOf", () => {
  it("takes the rule's first non-empty line, and names the asker and the request", () => {
    expect(riskNoteOf("  First line  \nSecond")).toBe("First line");
    expect(riskNoteOf("   ")).toBeUndefined();
    expect(riskNoteOf()).toBeUndefined();
    expect(askedLineOf("A bot", "operation")).toBe(
      "A bot asks to run an operation.",
    );
    expect(askedLineOf(undefined, "file_change")).toBe(
      "The agent asks to change files.",
    );
    expect(askedLineOf()).toBe("The agent asks for your approval.");
  });
});

describe("askOf", () => {
  it("splits the headline from the exact input and names a doubled tool once", () => {
    expect(askOf('Bash on Bash\n{\n  "command": "ls"\n}')).toEqual({
      input: '{\n  "command": "ls"\n}',
      summary: "Bash",
    });
    expect(askOf("Write on /tmp/x\n{}")).toEqual({
      input: "{}",
      summary: "Write on /tmp/x",
    });
    expect(askOf("git push origin main")).toEqual({
      summary: "git push origin main",
    });
    expect(askOf("Bash on Bashful")).toEqual({ summary: "Bash on Bashful" });
  });

  it("leaves no card text that names a tool twice", () => {
    expect(markup(askOf('Read on Read\n{"file":"a"}'))).not.toMatch(
      /(\S+) on \1\b/u,
    );
  });
});

describe("settledLineOf", () => {
  it("says how the request ended and who ended it", () => {
    const approval = {
      at: "2026-12-07T10:42:00.000Z",
      by: "You",
      outcome: "declined",
      summary: "git push origin main",
    } as const;
    expect(settledLineOf(approval)).toBe("Declined by You");
    expect(settledLineOf({ ...approval, outcome: "expired" })).toBe("Expired");
    expect(settledLineOf({ ...approval, outcome: "answered" })).toBe(
      "Answered by You",
    );
  });
});
