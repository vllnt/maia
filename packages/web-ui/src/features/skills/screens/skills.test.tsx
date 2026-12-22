import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HostProvider } from "../../../host/index.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";
import { screens } from "../index.js";

import { SkillsScreen } from "./skills.js";

const html = () =>
  renderToStaticMarkup(
    <HostProvider value={scriptedReads(answerWith({})).host}>
      <SkillsScreen />
    </HostProvider>,
  );

describe("the skills screens", () => {
  it("add one screen and replace none of another area", () => {
    expect(screens.map(({ id, label }) => [id, label])).toEqual([
      ["skills", "Skills"],
    ]);
  });
});

describe("the Skills screen before a Workspace is chosen", () => {
  it("asks for a Workspace key, reads nothing and shows both unavailable steps", () => {
    const { calls, host } = scriptedReads(answerWith({}));
    const page = renderToStaticMarkup(
      <HostProvider value={host}>
        <SkillsScreen />
      </HostProvider>,
    );
    expect(page).toContain("<h1>Skills</h1>");
    expect(page).toContain(
      '<label for="skills-workspace">Workspace key</label>',
    );
    expect(page).toContain("Enter a Workspace key to read its skills set.");
    expect(page).toContain("Sync a new set");
    expect(page).toContain("Attach a skill to an Agent");
    expect(calls).toEqual([]);
  });

  it("explains that the Node lists no Workspace keys yet", () => {
    expect(html()).toContain("The Node lists no keys yet.");
  });
});
