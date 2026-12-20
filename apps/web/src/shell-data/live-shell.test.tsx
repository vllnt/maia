import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LiveShellProvider } from "./live-shell";

describe("LiveShellProvider", () => {
  it("renders the shell's tree before the page connects, with no data", () => {
    expect(
      renderToStaticMarkup(
        <LiveShellProvider>
          <p>shell</p>
        </LiveShellProvider>,
      ),
    ).toContain("<p>shell</p>");
  });
});
