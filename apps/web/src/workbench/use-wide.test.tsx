import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { useWide } from "./use-wide";

const Probe = () => <p>{useWide() ? "wide" : "narrow"}</p>;

describe("useWide", () => {
  it("renders narrow on the server, so a page never opens a pane the window cannot hold", () => {
    expect(renderToStaticMarkup(<Probe />)).toBe("<p>narrow</p>");
  });
});
