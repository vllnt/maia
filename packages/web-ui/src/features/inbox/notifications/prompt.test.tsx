import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { BrowserPermission } from "./browser.js";
import { NotificationPrompt, PromptView } from "./prompt.js";

const promptHtml = (permission: BrowserPermission) =>
  renderToStaticMarkup(
    <PromptView onTurnOn={vi.fn()} permission={permission} />,
  );

describe("the Inbox's notification control", () => {
  it("offers a button to turn notifications on while the person has not chosen", () => {
    const markup = promptHtml("default");
    expect(markup).toContain(
      '<button type="button">Turn on notifications</button>',
    );
    expect(markup).toContain("never says what it asks");
  });

  it("says where to turn notifications on again once the browser refuses them, with no button", () => {
    const markup = promptHtml("denied");
    expect(markup).toContain("Notifications are off in your browser");
    expect(markup).toContain("settings");
    expect(markup).not.toContain("<button");
  });

  it.each(["granted", "unsupported"] as const)(
    "shows nothing when the permission is %s",
    (permission) => {
      expect(promptHtml(permission)).toBe("");
    },
  );

  it("shows nothing before the browser answers, and in a browser with no Notification API", () => {
    expect(renderToStaticMarkup(<NotificationPrompt />)).toBe("");
  });
});
