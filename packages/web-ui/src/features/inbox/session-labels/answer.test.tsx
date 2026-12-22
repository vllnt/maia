import type { Approval, ApprovalRespondResult } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CommandState } from "../../../command/index.js";
import {
  decided,
  makeApproval,
  makeQuestion,
  respondResult,
} from "../testing/approval-fixtures.js";

import { AnswerView } from "./answer.js";

type State = CommandState<ApprovalRespondResult>;

/** The markup as a person reads it: React's text separators removed. */
const text = (markup: string): string => markup.replaceAll("<!-- -->", "");

const IDLE: State = { status: "idle" };

const view = (approval: Approval, state: State = IDLE) =>
  text(
    renderToStaticMarkup(
      <AnswerView
        approval={approval}
        onChoose={vi.fn()}
        onRetry={vi.fn()}
        state={state}
      />,
    ),
  );

type ButtonState = "disabled" | "enabled" | "missing";

const buttonState = (markup: string, name: string): ButtonState => {
  const attributes = new RegExp(`<button([^>]*)>${name}</button>`, "u").exec(
    markup,
  )?.[1];
  if (attributes === undefined) return "missing";
  return attributes.includes("disabled") ? "disabled" : "enabled";
};

const status = (markup: string): string =>
  (
    /<p class="inbox-status"[^>]*>([^<]*)<\/p>/u.exec(markup)?.[1] ?? ""
  ).replaceAll("&#x27;", "'");

describe("the controls of a command waiting on a person", () => {
  it("offer Approve, Decline and a reason for declining that is optional", () => {
    const markup = view(makeApproval(1, { forSessionOffered: false }));
    expect(buttonState(markup, "Approve")).toBe("enabled");
    expect(buttonState(markup, "Decline")).toBe("enabled");
    expect(markup).toContain("Reason for declining (optional)</label>");
  });

  it("make Approve the primary choice", () => {
    const markup = view(makeApproval(1, { forSessionOffered: false }));
    expect(markup).toContain(
      '<button class="inbox-primary" type="button">Approve</button>',
    );
    expect(markup).not.toContain("Send answer");
  });

  it("offer approving for the Session only when the worker offered it, and say what it does", () => {
    const offered = view(makeApproval(1, { forSessionOffered: true }));
    expect(buttonState(offered, "Approve for this Session")).toBe("enabled");
    expect(offered).toContain("for the rest of the Session");
    const refused = view(makeApproval(1, { forSessionOffered: false }));
    expect(buttonState(refused, "Approve for this Session")).toBe("missing");
    expect(refused).not.toContain("for the rest of the Session");
  });

  it("label the reason field", () => {
    const markup = view(makeApproval(1));
    const field = /<input id="([^"]+)" type="text"/u.exec(markup);
    expect(markup).toContain(
      `<label for="${field?.[1] ?? ""}">Reason for declining (optional)</label>`,
    );
  });
});

describe("the controls of a question waiting on a person", () => {
  it("offer each option as a choice, a disabled Send answer until one is chosen, and Decline", () => {
    const markup = view(makeQuestion(1));
    expect(markup).toContain("<legend>Your answer</legend>");
    expect(markup).toContain("Use the staging database");
    expect(markup).toContain("Use the local database");
    expect(markup.match(/type="radio"/gu)).toHaveLength(2);
    expect(markup).not.toContain("checked");
    expect(buttonState(markup, "Send answer")).toBe("disabled");
    expect(buttonState(markup, "Decline")).toBe("enabled");
    expect(buttonState(markup, "Approve")).toBe("missing");
  });

  it("offer a field for a question without options, and a disabled Send answer until it holds text", () => {
    const { options, ...open } = makeQuestion(1);
    const markup = view(open);
    const field = /<textarea id="([^"]+)"/u.exec(markup);
    expect(markup).toContain(
      `<label for="${field?.[1] ?? ""}">Your answer</label>`,
    );
    expect(markup).not.toContain('type="radio"');
    expect(buttonState(markup, "Send answer")).toBe("disabled");
  });
});

describe("the controls of a request no longer waiting", () => {
  it.each([
    ["an approved command", decided(makeApproval(1), "approved")],
    ["a denied command", decided(makeApproval(1), "denied")],
    ["an expired command", decided(makeApproval(1), "expired")],
    ["a cancelled command", decided(makeApproval(1), "cancelled")],
    ["an answered question", decided(makeQuestion(1), "answered")],
  ])("offer nothing for %s", (_name, approval) => {
    const markup = view(approval);
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("<form");
    expect(status(markup)).toBe("");
  });
});

describe("the controls while an answer is in flight", () => {
  it("are all disabled, and say the answer is being sent", () => {
    const markup = view(makeApproval(1), { status: "running" });
    expect(buttonState(markup, "Approve")).toBe("disabled");
    expect(buttonState(markup, "Approve for this Session")).toBe("disabled");
    expect(buttonState(markup, "Decline")).toBe("disabled");
    expect(status(markup)).toBe("Sending your answer…");
    expect(markup).toContain('data-status="running"');
  });

  it("disable Send answer and Decline of a question", () => {
    const markup = view(makeQuestion(1), { status: "running" });
    expect(buttonState(markup, "Send answer")).toBe("disabled");
    expect(buttonState(markup, "Decline")).toBe("disabled");
  });
});

describe("what came of an answer the Node took", () => {
  it("is announced as a status that is read out, and empty before an answer", () => {
    const markup = view(makeApproval(1));
    expect(markup).toContain('role="status"');
    expect(markup).toContain('data-status="idle"');
    expect(status(markup)).toBe("");
  });

  it.each([
    ["approved", makeApproval(1), "Approved."],
    ["denied", makeApproval(1), "Denied."],
    ["answered", makeQuestion(1), "Answered."],
  ] as const)(
    "says the Node recorded the request %s",
    (outcome, request, words) => {
      const answered = decided(request, outcome);
      const markup = view(answered, {
        receipt: respondResult(answered, "command_one"),
        status: "done",
      });
      expect(status(markup)).toBe(words);
      expect(markup).toContain('data-status="done"');
    },
  );

  it("says when the Node had already recorded the answer, as for a retry", () => {
    const answered = decided(makeApproval(1), "approved");
    const markup = view(answered, {
      receipt: {
        ...respondResult(answered, "command_one"),
        delivery: "duplicate",
      },
      status: "done",
    });
    expect(status(markup)).toBe(
      "Approved. The Node had already recorded this answer.",
    );
  });
});

describe("what came of an answer that failed", () => {
  it("offers Retry answer after the Node did not answer", () => {
    const markup = view(makeApproval(1), {
      reason: "offline",
      status: "failed",
    });
    expect(buttonState(markup, "Retry answer")).toBe("enabled");
    expect(status(markup)).toContain("may or may not be recorded");
    expect(markup).toContain('data-status="failed"');
  });

  it.each([
    [{ code: "approval_closed", reason: "unknown" }, "already answered"],
    [{ code: "approval_expired", reason: "unknown" }, "expired"],
    [{ code: "approval_request_changed", reason: "unknown" }, "no longer"],
    [{ reason: "conflict" }, "gone or has changed"],
    [{ reason: "denied" }, "may not answer"],
    [{ reason: "unavailable" }, "does not take answers"],
  ] as const)(
    "words a refused answer %j in the screen's own words, with no retry",
    (failure, words) => {
      const markup = view(makeApproval(1), { ...failure, status: "failed" });
      expect(status(markup)).toContain(words);
      expect(buttonState(markup, "Retry answer")).toBe("missing");
    },
  );

  it("shows the settled request with no controls beside the words that say why", () => {
    const settled = decided(makeApproval(1), "denied", { actorId: "node" });
    const markup = view(settled, {
      code: "approval_closed",
      reason: "unknown",
      status: "failed",
    });
    expect(markup).not.toContain("Approve");
    expect(buttonState(markup, "Decline")).toBe("missing");
    expect(status(markup)).toContain("already answered or closed");
  });
});
