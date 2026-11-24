import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Scrim } from "./scrim";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

describe("the scrim", () => {
  const markup = renderToStaticMarkup(
    <Scrim name="right-pane" onClose={ignore} />,
  );

  it("names its pane and sits under the 40 px top bar", () => {
    expect(markup).toContain('data-scrim="right-pane"');
    expect(markup).toContain("top-10");
  });

  it("is a button that screen readers and the Tab key skip, and that wide screens never show", () => {
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('tabindex="-1"');
    expect(markup).toContain("lg:hidden");
  });
});
