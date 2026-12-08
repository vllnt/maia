import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BotProposal, confirmationLineOf, ProposalCard } from "./confirmation";

const PROPOSAL = {
  botId: "principal_release_bot",
  digest: `sha256:${"c".repeat(64)}`,
  input: '{\n  "title": "Ship the docs"\n}',
  operation: "session.create",
  status: "pending",
} as const;

describe("ProposalCard", () => {
  it("names the bot, shows the operation and its input, and offers Approve and Deny alone", () => {
    const html = renderToStaticMarkup(
      <ProposalCard
        confirmation={{ ...PROPOSAL, botName: "Release bot" }}
        itemId="inbox_one"
      />,
    );
    expect(html).toContain("Waiting for approval");
    expect(html).toMatch(
      /<pre aria-label="Request"[^>]*>session\.create<\/pre>/u,
    );
    expect(html).toContain("&quot;title&quot;: &quot;Ship the docs&quot;");
    expect(html).toContain("Release bot asks to run an operation.");
    expect(html).toMatch(/>Approve</u);
    expect(html).toMatch(/>Deny</u);
    expect(html).not.toContain("Always in this Session");
  });

  it("names the bot by its id without a name", () => {
    expect(
      renderToStaticMarkup(
        <ProposalCard confirmation={PROPOSAL} itemId="inbox_one" />,
      ),
    ).toContain("principal_release_bot asks to run an operation.");
  });

  it("reads the proposal before it shows a card", () => {
    expect(renderToStaticMarkup(<BotProposal itemId="inbox_one" />)).toContain(
      "Reading the proposal…",
    );
  });
});

describe("confirmationLineOf", () => {
  it("shows the card while pending and no reply went, and a line otherwise", () => {
    expect(confirmationLineOf(PROPOSAL, { status: "idle" })).toBeUndefined();
    expect(
      confirmationLineOf(PROPOSAL, { status: "failed", text: "No." }),
    ).toBeUndefined();
    expect(confirmationLineOf(PROPOSAL, { status: "sending" })).toBe(
      "Sending your answer to the Node…",
    );
    expect(
      confirmationLineOf(PROPOSAL, { approve: false, status: "done" }),
    ).toBe("Denied.");
    expect(confirmationLineOf({ status: "expired" }, { status: "idle" })).toBe(
      "This proposal expired before anyone answered it.",
    );
    expect(
      confirmationLineOf({ status: "confirmed" }, { status: "idle" }),
    ).toBe("Approved.");
  });
});
