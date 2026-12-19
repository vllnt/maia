import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ActiveExtension, ActiveExtensionsProvider } from "./active";
import { BOARD_EXTENSION, SHELL_EXTENSIONS } from "./registry";

const board = (
  <ActiveExtension fallback={<i>gone</i>} id={BOARD_EXTENSION}>
    <b>board</b>
  </ActiveExtension>
);

describe("ActiveExtension", () => {
  it("shows an extension the registry keeps active, with no provider", () => {
    expect(renderToStaticMarkup(board)).toBe("<b>board</b>");
  });

  it("shows the fallback, or nothing, once the extension is off", () => {
    expect(
      renderToStaticMarkup(
        <ActiveExtensionsProvider active={[]}>
          {board}
        </ActiveExtensionsProvider>,
      ),
    ).toBe("<i>gone</i>");
    expect(
      renderToStaticMarkup(
        <ActiveExtensionsProvider active={[]}>
          <ActiveExtension id={BOARD_EXTENSION}>board</ActiveExtension>
        </ActiveExtensionsProvider>,
      ),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        <ActiveExtensionsProvider active={SHELL_EXTENSIONS}>
          {board}
        </ActiveExtensionsProvider>,
      ),
    ).toBe("<b>board</b>");
  });
});
