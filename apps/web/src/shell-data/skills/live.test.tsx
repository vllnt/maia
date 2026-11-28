import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SettingsData } from "../../preview-shell/settings";

import { InstructionsLive, SkillsLive } from "./live";

const data: SettingsData = {
  counts: { agents: 0 },
  now: Date.parse("2026-11-24T12:00:00.000Z"),
  projects: [{ id: "project_web", name: "Web" }],
  remembered: false,
  workspaceId: "node",
  workspaces: [{ id: "node", name: "Workspace" }],
};

describe("Settings › Skills and Rules over the Node", () => {
  // Settings renders a section outside the frame's own connection: one that reads without its own fails the whole section.
  it("render outside the frame's connection, waiting for the page to connect", () => {
    expect(() =>
      renderToStaticMarkup(<SkillsLive data={data} />),
    ).not.toThrow();
    expect(() =>
      renderToStaticMarkup(<InstructionsLive data={data} />),
    ).not.toThrow();
  });
});
