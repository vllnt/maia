import type { SessionContextBreakdown } from "@maiaos/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DockHost } from "../../dock";

import { ContextMeter } from "./context-meter";

const REPORTED: SessionContextBreakdown = {
  basis: "reported",
  segments: [
    { basis: "estimated", kind: "system", percent: 6, tokens: 60_000 },
    { basis: "estimated", kind: "tools", percent: 11, tokens: 110_000 },
    { basis: "estimated", kind: "messages", percent: 18, tokens: 180_000 },
    { basis: "estimated", kind: "tool_outputs", percent: 6, tokens: 60_000 },
  ],
  totalTokens: 410_000,
  windowTokens: 1_000_000,
};

const renderView = (
  breakdown?: SessionContextBreakdown,
  initialOpen = false,
): string =>
  renderToStaticMarkup(
    <DockHost>
      <ContextMeter
        breakdown={breakdown}
        forceVisible
        initialOpen={initialOpen}
      />
    </DockHost>,
  );

describe("ContextMeter", () => {
  it("leaves the server empty until the browser knows meter visibility", () => {
    expect(
      renderToStaticMarkup(
        <DockHost>
          <ContextMeter breakdown={REPORTED} />
        </DockHost>,
      ),
    ).toBe("");
  });

  it("renders em dash without a meter bar when breakdown is absent", () => {
    const html = renderView();
    expect(html).toContain("Context");
    expect(html).toContain("—");
    expect(html).not.toContain('role="meter"');
  });

  it("renders stacked meter, Est. badge, disclosure button, and legend outside meter", () => {
    const html = renderView(REPORTED);
    expect(html).toContain("Last reported context");
    expect(html).toContain("Est.");
    expect(html).toContain("410k / 1m (41%)");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('role="meter"');
    expect(html).toContain('aria-valuenow="41"');
    expect(html).toContain("bg-[oklch(var(--ctx-system))]");
    expect(html).toContain("bg-[oklch(var(--ctx-tools))]");
    expect(html).toContain("bg-[oklch(var(--ctx-messages))]");
    expect(html).toContain("bg-[oklch(var(--ctx-tool-outputs))]");
    expect(html.indexOf('role="meter"')).toBeLessThan(html.indexOf("<ul"));
  });

  it("preserves overflow percentages in text while clamping the meter graphic to 100%", () => {
    const overflow: SessionContextBreakdown = {
      basis: "reported",
      overestimated: true,
      segments: [
        { basis: "estimated", kind: "messages", percent: 70, tokens: 700_000 },
        { basis: "estimated", kind: "other", percent: 40, tokens: 400_000 },
      ],
      totalTokens: 1_100_000,
      windowTokens: 1_000_000,
    };
    const html = renderView(overflow, true);
    expect(html).toContain("1.1m / 1m (110%)");
    expect(html).toContain('aria-valuenow="100"');
    expect(html).toContain(
      "Observed bytes exceeded reported total; shares normalized.",
    );
    expect(html).toContain("Unattributed");
    expect(html).toContain("Open Usage");
  });

  it("omits capacity meter and window percent for windowless estimated harnesses", () => {
    const estimated: SessionContextBreakdown = {
      basis: "estimated",
      segments: [
        { basis: "estimated", kind: "system", percent: 25, tokens: 3500 },
        { basis: "estimated", kind: "messages", percent: 75, tokens: 10_500 },
      ],
      totalTokens: 14_000,
    };
    const html = renderView(estimated, true);
    expect(html).toContain("Estimated context");
    expect(html).toContain("~14k est.");
    expect(html).not.toContain('role="meter"');
    expect(html).toContain(
      "Observed token estimate; harness reported no window size.",
    );
    expect(html).not.toContain("% win");
  });
});
