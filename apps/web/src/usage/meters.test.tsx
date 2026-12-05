import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  after,
  HOUR,
  NOW,
  snapshotOf,
  usageResult,
  windowOf,
} from "../testing/usage-fixtures";

import { displayUsage } from "./display";
import { UsageMeters } from "./meters";

const markupOf = (...results: ReturnType<typeof usageResult>[]) =>
  renderToStaticMarkup(
    <UsageMeters usage={displayUsage({ readAt: NOW, results })} />,
  );

const SESSION = windowOf({
  id: "five_hour",
  kind: "session",
  resetsAt: after(3 * HOUR),
  usedPercent: 42,
  windowMinutes: 300,
});

describe("the usage meters", () => {
  const markup = markupOf(
    usageResult("connection-a", snapshotOf([SESSION, windowOf()])),
  );

  it("names the account, then a meter per window with the Node's figure", () => {
    expect(markup).toContain(">connection-a</p>");
    expect(markup.match(/role="meter"/gu)).toHaveLength(2);
    expect(markup).toContain('aria-valuenow="42"');
    expect(markup).toContain('aria-valuenow="7"');
    expect(markup).toContain('aria-label="connection-a 5h"');
    expect(markup).toContain('aria-valuetext="42% used, resets in 3h"');
    expect(markup).toMatch(/data-testid="usage-figure">42%<\/span>/u);
    expect(markup).toMatch(/data-testid="usage-figure">7%<\/span>/u);
  });

  it("draws a 1px hairline in the app's tokens, filled to the figure, and no colour literal", () => {
    expect(markup).toContain("h-px rounded-none bg-border");
    expect(markup).toContain("width:42%");
    // The UI package computes the width as a ratio, so a figure of 7 may read 7.000000000000001%.
    expect(markup).toMatch(
      /aria-valuenow="7"[^>]*><div[^>]*style="[^"]*width:7(?:\.0+1)?%"/u,
    );
    expect(markup).not.toMatch(
      /#[\da-f]{3,8}\b|oklch|rgb\(|bg-(?:zinc|gray)/iu,
    );
  });

  it("shows the reset time as a time element, in muted mono, only on the window that has one", () => {
    expect(markup.match(/<time/gu)).toHaveLength(1);
    expect(markup).toMatch(
      new RegExp(
        `<time[^>]*text-muted-foreground[^>]*datetime="${after(3 * HOUR)}"[^>]*>in 3h</time>`,
        "iu",
      ),
    );
  });

  it("hides the visible words from a screen reader, which hears the meter once", () => {
    expect(markup.match(/aria-hidden="true"/gu)).toHaveLength(5);
  });

  it("shows the Node's words for an account that has no windows, and no meter", () => {
    const note = markupOf(
      usageResult("connection-b", {
        checkedAt: after(0),
        unavailable: {
          message: "This Codex account is not signed in.",
          reason: "signed_out",
        },
        windows: [],
      }),
    );
    expect(note).toContain(">connection-b</p>");
    expect(note).toContain(">This Codex account is not signed in.</p>");
    expect(note).not.toContain('role="meter"');
  });

  it("renders an empty list for no account", () => {
    expect(markupOf()).toBe("<ul></ul>");
  });
});
