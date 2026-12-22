import { describe, expect, it } from "vitest";

import { projectHref, settingsHref, workspaceHref } from "./route";

const W = "/preview/w/maia-labs";

describe("hrefs", () => {
  it("builds Workspace and Project addresses with escaped ids", () => {
    expect(workspaceHref("maia-labs")).toBe(W);
    expect(workspaceHref("client work")).toBe("/preview/w/client%20work");
    expect(projectHref("maia-labs", "pantry")).toBe(`${W}/p/pantry`);
  });

  it("builds the Settings list and one of its pages", () => {
    expect(settingsHref()).toBe("/preview/settings");
    expect(settingsHref("providers")).toBe("/preview/settings/providers");
  });
});
