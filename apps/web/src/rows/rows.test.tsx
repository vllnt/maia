import { TooltipProvider } from "@vllnt/ui";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DisabledIconButton, DisabledRow, LATER_VERSION_HINT } from "./index";
import { FOCUS, ROW } from "./row-styles";

const render = (node: ReactNode) =>
  renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);

describe("a disabled row", () => {
  const markup = render(<DisabledRow>routines</DisabledRow>);

  it("is an aria-disabled button with no link, so a press does nothing and no route can 404", () => {
    expect(markup).toContain('aria-disabled="true"');
    expect(markup).toContain('type="button"');
    expect(markup).not.toContain("href=");
    expect(markup).not.toMatch(/<button[^>]*\sdisabled/u);
  });

  it("says why it does nothing, to a screen reader without the tooltip", () => {
    expect(markup).toContain(`>${LATER_VERSION_HINT}</span>`);
    expect(markup).toContain("aria-describedby=");
  });
});

describe("a disabled icon button", () => {
  it("is named for what it would do and carries its own hint", () => {
    const markup = render(
      <DisabledIconButton hint="Soon." label="Attach">
        <svg />
      </DisabledIconButton>,
    );
    expect(markup).toContain('aria-label="Attach"');
    expect(markup).toContain(">Soon.</span>");
    expect(markup).toContain('aria-disabled="true"');
  });

  it("falls back to the later-version hint", () => {
    expect(
      render(
        <DisabledIconButton label="Search">
          <svg />
        </DisabledIconButton>,
      ),
    ).toContain(`>${LATER_VERSION_HINT}</span>`);
  });
});

describe("the row styles", () => {
  it("share one focus ring and one quiet row, with no colour literal", () => {
    expect(FOCUS).toContain("focus-visible:ring-ring");
    expect(ROW).toContain("text-muted-foreground");
    expect(`${FOCUS} ${ROW}`).not.toMatch(/#[\da-f]{3,6}|\b(?:rgb|hsl)\(/iu);
  });
});
