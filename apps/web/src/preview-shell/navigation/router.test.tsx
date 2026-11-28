import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ShellLink } from "./router";

describe("the shell's links", () => {
  it("render a plain anchor to the in-app address, with its attributes", () => {
    const html = renderToStaticMarkup(
      <ShellLink aria-current="page" href="/preview/settings/node" title="Node">
        Node
      </ShellLink>,
    );
    expect(html).toContain('href="/preview/settings/node"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain(">Node</a>");
  });
});
