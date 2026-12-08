import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RiskNote, riskNoteOf, WaitingLine, WhyAsked } from "./card.js";

describe("the risk note of a rule", () => {
  it("is the first line of the rule, and none from a blank rule", () => {
    expect(riskNoteOf("  Writes outside the worktree.\nSecond line.")).toBe(
      "Writes outside the worktree.",
    );
    expect(riskNoteOf(" \n ")).toBeUndefined();
  });
});

describe("the parts of an approval card", () => {
  it("say a request waits", () => {
    expect(
      renderToStaticMarkup(<WaitingLine text="Waiting for approval" />),
    ).toBe('<p class="inbox-waiting">Waiting for approval</p>');
  });

  it("show the first line of the rule as the risk note, and nothing without a rule", () => {
    expect(
      renderToStaticMarkup(<RiskNote reason={"Writes outside.\nMore."} />),
    ).toBe(
      '<p class="inbox-risk" data-risk-note="" title="Writes outside.">Writes outside.</p>',
    );
    expect(renderToStaticMarkup(<RiskNote />)).toBe("");
  });

  it("disclose who asks and the whole rule behind a summary a person opens", () => {
    expect(
      renderToStaticMarkup(
        <WhyAsked asked="codex asks to call a tool." rule="Line one\nTwo" />,
      ),
    ).toBe(
      '<details class="inbox-why"><summary>Why am I being asked this?</summary><p>codex asks to call a tool.</p><p class="inbox-why-rule">Line one\\nTwo</p></details>',
    );
  });
});
