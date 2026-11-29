import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SessionTranscript } from "./workbench";

describe("a Session's transcript while it loads", () => {
  it("names its placeholder on a status role, where a name is allowed", () => {
    const markup = renderToStaticMarkup(
      <SessionTranscript stream={{ status: "loading" }} />,
    );
    expect(markup).toMatch(
      /^<div aria-busy="true" aria-label="Loading messages" class="[^"]*" role="status">/u,
    );
  });
});
