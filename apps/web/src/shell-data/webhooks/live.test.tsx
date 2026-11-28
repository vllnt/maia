import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WebhooksLive } from "./live";

describe("Settings › Webhooks over the page's connection", () => {
  // Settings renders a section outside the frame's own connection: one that reads without its own fails the whole section.
  it("renders outside the frame's connection, listing what the settings read gave until the page connects", () => {
    const markup = renderToStaticMarkup(
      <WebhooksLive
        webhooks={[
          {
            events: ["session.idle"],
            id: "hook_one",
            url: "https://a.example/in",
          },
        ]}
      />,
    );
    expect(markup).toContain("https://a.example/in");
    expect(markup).toContain("maia webhooks add");
    expect(markup).not.toContain(">Remove<");
  });
});
