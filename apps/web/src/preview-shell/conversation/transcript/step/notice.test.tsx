import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { TurnState } from "../../..";

import { TurnNotice } from "./notice";

const html = (turn: TurnState) =>
  renderToStaticMarkup(<TurnNotice turn={turn} />);

describe("TurnNotice", () => {
  it("shows nothing for an idle turn", () => {
    expect(html({ kind: "idle" })).toBe("");
  });

  it("runs the ASCII spinner while a named step runs", () => {
    const markup = html({
      kind: "working",
      step: "Running the day view tests",
    });
    expect(markup).toContain("ascii-run");
    expect(markup).toContain('aria-label="Running"');
    expect(markup).toContain("Working: Running the day view tests");
  });

  it("waits with the ASCII spinner while the turn thinks", () => {
    const markup = html({ kind: "working" });
    expect(markup).toContain("ascii-wait");
    expect(markup).toContain('aria-label="Thinking"');
    expect(markup).toContain("Working…");
  });

  it("never pulses a coloured dot", () => {
    expect(html({ kind: "working" })).not.toContain("animate-pulse");
    expect(html({ kind: "working" })).not.toContain("rounded-full");
  });

  it.each([
    [{ kind: "question", question: "Which one?" }, "--status-needs-you"],
    [{ kind: "failed", reason: "It broke." }, "--status-failed"],
  ] as const)("keeps colour for status only: %j", (turn, token) => {
    expect(html(turn)).toContain(token);
  });

  it("folds the Node's own words for a failure under the plain reason", () => {
    const markup = html({
      detail:
        "The integration authorization reached its maximum unsettled permits.",
      kind: "failed",
      reason: "Stopped: the Node was busy",
    });
    expect(markup).toMatch(
      /Stopped: the Node was busy[\s\S]*<details[\s\S]*What the Node said[\s\S]*maximum unsettled permits/u,
    );
  });

  it("shows a pause in the muted text colour with when it resumes", () => {
    const markup = html({ kind: "paused", resumes: "at 14:00" });
    expect(markup).toContain("Resumes at 14:00");
    expect(markup).not.toContain("--status-");
  });
});
