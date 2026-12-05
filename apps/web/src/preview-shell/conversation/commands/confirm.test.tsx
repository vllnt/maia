import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CommandRun } from "../../chat-tools";

import { CommandConfirm } from "./confirm";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const markup = (run: CommandRun) =>
  renderToStaticMarkup(
    <CommandConfirm
      askAgain={ignore}
      cancel={ignore}
      confirm={ignore}
      retry={ignore}
      run={run}
    />,
  );

/** The text between the tags of rendered markup, each part joined by `separator`. */
const textOf = (html: string, separator: string) =>
  html.split(/<[^>]*>/u).join(separator);

/** The words a person reads, without the markup around the command's line. */
const words = (run: CommandRun) => textOf(markup(run), "");

const AT = { line: "/compact", sessionId: "session_one" } as const;

/** An operation ID, such as `session.command.list`. */
const OPERATION_ID = /\b[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+\b/u;

describe("CommandConfirm", () => {
  it("shows nothing while no command runs", () => {
    expect(markup({ status: "idle" })).toBe("");
  });

  it("asks before a mutating command, with what it does, Run and Cancel", () => {
    const html = markup({
      ...AT,
      does: "It summarizes the conversation so far.",
      status: "ready",
    });
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Run /compact"');
    expect(html).toContain("It summarizes the conversation so far.");
    expect(html).toContain("It runs as the next turn, after any running one.");
    expect(html.indexOf(">Run<")).toBeLessThan(html.indexOf(">Cancel<"));
  });

  it("says each step of a command on its way", () => {
    expect(words({ ...AT, status: "previewing" })).toContain(
      "Asking the Node about /compact…",
    );
    expect(words({ ...AT, status: "confirming" })).toContain(
      "Running /compact…",
    );
    expect(words({ ...AT, status: "done" })).toContain(
      "/compact sent. It runs as the next turn.",
    );
  });

  it("offers to ask again after the offer ran out", () => {
    const html = markup({ ...AT, status: "expired" });
    expect(html).toContain("ran out");
    expect(html).toContain(">Ask again<");
  });

  it("says a command the Node never answered may have run, and offers the same run again", () => {
    const html = markup({ ...AT, status: "unanswered" });
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-label="Run /compact"');
    expect(words({ ...AT, status: "unanswered" })).toContain(
      "The Node did not answer, so /compact may have run.",
    );
    expect(html).not.toContain("did not run");
    expect(html.indexOf(">Try again<")).toBeLessThan(html.indexOf(">Dismiss<"));
  });

  it("names no operation ID in any step", () => {
    const steps: CommandRun[] = [
      { ...AT, does: "It summarizes.", status: "ready" },
      { ...AT, status: "previewing" },
      { ...AT, status: "confirming" },
      { ...AT, status: "done" },
      { ...AT, status: "expired" },
      { ...AT, status: "unanswered" },
    ];
    const words = textOf(steps.map((step) => markup(step)).join(" "), " ");
    expect(words).not.toMatch(OPERATION_ID);
  });

  it("says a refusal in plain words as an alert", () => {
    const html = markup({
      ...AT,
      status: "failed",
      text: "The Session changed since you asked. Ask again.",
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain("The Session changed since you asked. Ask again.");
  });
});
