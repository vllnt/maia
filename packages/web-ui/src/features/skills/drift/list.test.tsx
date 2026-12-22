import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  COMMIT,
  digest,
  DRIFTED,
  UNPINNED,
} from "../testing/skills-fixtures.js";

import { SkillsView } from "./list.js";

describe("a Workspace's pinned set", () => {
  const html = renderToStaticMarkup(<SkillsView shown={DRIFTED} />);

  it("shows the set, its source commit and revision", () => {
    expect(html).toContain("Skills of team");
    expect(html).toContain("<dt>Set</dt><dd>sha256:999999999999</dd>");
    expect(html).toContain(`<dd>${COMMIT.slice(0, 12)}</dd>`);
    expect(html).toContain("<dt>Revision</dt><dd>2</dd>");
  });

  it("says each skill's state in words, edited and missing as drift", () => {
    expect(html).toContain('data-state="in_sync"');
    expect(html).toContain('<strong class="skill-state">In sync.</strong>');
    expect(html).toContain(
      '<strong class="skill-state">Edited here.</strong> This Node&#x27;s folder differs from the pin.',
    );
    expect(html).toContain(
      '<strong class="skill-state">Missing here.</strong>',
    );
    expect(html).toContain("Differs from the pin: 2 of 3 skills.");
  });

  it("shows the pinned and local digest of a skill, and None where a side is absent", () => {
    expect(html).toContain("<dt>On this Node</dt><dd>sha256:eeeeeeeeeeee</dd>");
    expect(html).toContain("<dt>On this Node</dt><dd>None</dd>");
  });

  it("lists each file the pin holds for a skill", () => {
    expect(html).toContain("2 pinned files");
    expect(html).toContain("<code>scripts/check.sh</code>");
    expect(html).toContain("1 pinned file<");
  });
});

describe("a Workspace with nothing pinned", () => {
  it("shows the empty state and no skill list", () => {
    const html = renderToStaticMarkup(<SkillsView shown={UNPINNED} />);
    expect(html).toContain("No skills set is pinned for this Workspace yet.");
    expect(html).not.toContain("<ul");
    expect(html).not.toContain("<dl");
  });

  it("shows a skill that only this Node holds as added here", () => {
    const html = renderToStaticMarkup(
      <SkillsView
        shown={{
          ...UNPINNED,
          skills: [{ localDigest: digest("f"), name: "mine", state: "added" }],
        }}
      />,
    );
    expect(html).toContain("Added here.");
    expect(html).toContain("<dt>Pinned</dt><dd>None</dd>");
    expect(html).not.toContain("pinned file");
  });
});

describe("a pin that no longer holds", () => {
  it("says so, and that every skill reads as added", () => {
    const html = renderToStaticMarkup(
      <SkillsView shown={{ ...DRIFTED, tampered: true }} />,
    );
    expect(html).toContain("The recorded pin does not hold");
    expect(html).toContain("Every skill reads as added.");
  });
});
