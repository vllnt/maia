import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CustomizeHost } from "./host";
import { WidgetSlot } from "./host";
import { CustomizePanel } from "./use-customize";

describe("the customise views before a person changed anything", () => {
  it("add nothing to the frame: no style sheet, no preview bar, no panel, no widget", () => {
    expect(renderToStaticMarkup(<CustomizeHost />)).toBe("");
    expect(renderToStaticMarkup(<WidgetSlot slot="rail" />)).toBe("");
    expect(renderToStaticMarkup(<WidgetSlot slot="rail-foot" />)).toBe("");
  });

  it("offer the request field, each layer's controls, undo and reset", () => {
    const html = renderToStaticMarkup(<CustomizePanel />);
    const expected = [
      'aria-label="Describe a change"',
      "Density",
      "Corners",
      "Font",
      'aria-label="Working colour"',
      'aria-label="Move Inbox down"',
      'aria-label="Hide Routines"',
      'aria-label="Sessions to show"',
      "Undo last change",
      "Reset to default",
    ];
    expect(expected.filter((text) => !html.includes(text))).toStrictEqual([]);
  });

  it("show the default as the pressed choice, with undo and reset off while nothing was kept", () => {
    const html = renderToStaticMarkup(<CustomizePanel />);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Comfortable</u);
    expect(html).toMatch(/aria-pressed="false"[^>]*>Compact</u);
    expect(html).toMatch(/disabled=""[^>]*>Undo last change</u);
    expect(html).toMatch(/disabled=""[^>]*>Reset to default</u);
  });
});
