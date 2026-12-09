import type { InboxRespondResult } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CommandState } from "../../../command/index.js";
import {
  BOT,
  decidedProposal,
  makeProposal,
  makeProposalItem,
  proposalRespondResult,
} from "../testing/approval-fixtures.js";

import { decisionText, inputText, ProposalView, standing } from "./detail.js";
import type { Proposal } from "./read.js";

type State = CommandState<InboxRespondResult>;

/** The markup as a person reads it: React's text separators removed. */
const text = (markup: string): string => markup.replaceAll("<!-- -->", "");

const IDLE: State = { status: "idle" };

const item = makeProposalItem(1);

const view = (proposal: Proposal, state: State = IDLE) =>
  text(
    renderToStaticMarkup(
      <ProposalView
        onDecide={vi.fn()}
        onRetry={vi.fn()}
        shown={{ item, proposal }}
        state={state}
      />,
    ),
  );

const buttonOf = (markup: string, name: string) =>
  new RegExp(`<button([^>]*)>${name}</button>`, "u").exec(markup)?.[1];

const done = (proposal: Proposal, delivery: "duplicate" | "new"): State => ({
  receipt: { ...proposalRespondResult(proposal, "command_one"), delivery },
  status: "done",
});

describe("a bot's proposal while it waits", () => {
  it("names the bot, the operation, its input as pretty JSON, its targets and its expiry", () => {
    const markup = view(makeProposal(1));
    expect(markup).toContain('<h2 tabindex="-1">Bot proposal</h2>');
    expect(markup).toContain(`<dt>From</dt><dd>${BOT.name}</dd>`);
    expect(markup).toContain(
      '<pre aria-label="Operation" class="inbox-request">session.archive</pre>',
    );
    expect(markup).toContain(
      '<pre aria-label="Input" class="inbox-request">{\n  &quot;commandId&quot;: &quot;command_proposed&quot;,',
    );
    expect(markup).toContain(
      "<dt>Targets</dt><dd>session session_inbox_one</dd>",
    );
    expect(markup).toContain("<dt>Expires</dt>");
    expect(markup).toContain("2026-11-23 11:00 UTC");
    expect(markup).toContain(
      '<p class="inbox-waiting">Waiting for approval</p>',
    );
  });

  it("offers Approve as the primary choice, and Decline with an optional reason the bot reads back", () => {
    const markup = view(makeProposal(1));
    expect(buttonOf(markup, "Approve")).toBe(
      ' class="inbox-primary" type="button"',
    );
    expect(buttonOf(markup, "Decline")).toBe(' type="submit"');
    expect(markup).toContain("Reason for declining (optional)");
    expect(markup).toMatch(/<input id="[^"]+" type="text" value=""\/>/u);
  });

  it("says why the person is asked", () => {
    expect(view(makeProposal(1))).toContain(
      `<summary>Why am I being asked this?</summary><p>${BOT.name} asks to run an operation on this Node.</p>`,
    );
  });

  it("shows an input that holds markup as text, never as HTML", () => {
    const markup = view(
      makeProposal(1, { input: { title: "<img src=x onerror=alert(1)>" } }),
    );
    expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(markup).not.toContain("<img");
  });

  it("turns every choice off while a decision is in flight", () => {
    const markup = view(makeProposal(1), { status: "running" });
    expect(buttonOf(markup, "Approve")).toContain("disabled");
    expect(buttonOf(markup, "Decline")).toContain("disabled");
    expect(markup).toContain("Sending your decision…");
  });

  it("offers a retry after a decision the Node did not acknowledge", () => {
    const markup = view(makeProposal(1), {
      reason: "offline",
      status: "failed",
    });
    expect(buttonOf(markup, "Retry decision")).toBe(' type="button"');
    expect(markup).toContain("may or may not be recorded");
  });
});

describe("a bot's proposal once decided", () => {
  it("shows the Node's answer in place of the proposal read, with no choice left", () => {
    const pending = makeProposal(1);
    const markup = view(
      pending,
      done(decidedProposal(pending, "confirmed"), "new"),
    );
    expect(markup).toContain('data-state="approved"');
    expect(markup).toContain("<dt>Outcome</dt><dd>Approved</dd>");
    expect(markup).toContain("<dt>Decided by</dt><dd>You</dd>");
    expect(markup).not.toContain(">Approve</button>");
    expect(markup).not.toContain("Waiting for approval");
    expect(markup).toContain('data-status="done" role="status">Approved.</p>');
  });

  it("names the receipt of the operation a confirmed proposal ran", () => {
    const ran = makeProposal(1, {
      resolution: {
        actorId: "actor_local_user",
        executedReceiptId: "receipt_ran",
        resolvedAt: "2026-11-23T10:04:00.000Z",
      },
      status: "confirmed",
    });
    expect(view(ran)).toContain("<dt>Receipt</dt><dd>receipt_ran</dd>");
  });

  it("shows the reason the person gave for a denial", () => {
    const denied = makeProposal(1, {
      resolution: {
        actorId: "actor_local_user",
        reason: "Not now: the docs stay.",
        resolvedAt: "2026-11-23T10:04:00.000Z",
      },
      status: "denied",
    });
    const markup = view(denied);
    expect(markup).toContain("<dt>Outcome</dt><dd>Denied</dd>");
    expect(markup).toContain("<dt>Reason</dt><dd>Not now: the docs stay.</dd>");
    expect(markup).not.toContain(">Decline</button>");
  });

  it("shows an expired proposal as expired, with no choice", () => {
    const markup = view(makeProposal(1, { status: "expired" }));
    expect(markup).toContain('data-state="expired"');
    expect(markup).not.toContain(">Approve</button>");
  });
});

describe("the words of a decision", () => {
  it("say what the Node recorded, and that it had already recorded a replay", () => {
    const denied = decidedProposal(makeProposal(1), "denied");
    expect(decisionText(done(denied, "new"))).toBe("Denied.");
    expect(decisionText(done(denied, "duplicate"))).toBe(
      "Denied. The Node had already recorded this decision.",
    );
    expect(decisionText(IDLE)).toBe("");
  });

  it.each([
    ["approval_closed", "This proposal was already decided"],
    ["approval_expired", "This proposal expired"],
    ["approval_request_changed", "no longer the one you read"],
    ["session_busy", "The Node refused this decision (session_busy)"],
  ])("show the Node's refusal %s in words", (code, words) => {
    expect(
      decisionText({ code, reason: "unknown", status: "failed" }),
    ).toContain(words);
  });

  it("keep the proposal read until the Node answers", () => {
    const read = makeProposal(1);
    expect(standing(read, IDLE)).toBe(read);
    expect(standing(read, { status: "running" })).toBe(read);
  });

  it("print the input as pretty JSON", () => {
    expect(inputText({ a: 1, b: ["x"] })).toBe(
      '{\n  "a": 1,\n  "b": [\n    "x"\n  ]\n}',
    );
  });
});
