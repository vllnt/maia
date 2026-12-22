import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AgentRow, Project } from "../..";
import { PREVIEW_DATA } from "../../testing/workspace";

import { ProjectList } from "./projects";

/** A Project with its default Agent and `count - 1` Agents of its own. */
const crowded = (count: number): Project => ({
  agents: Array.from({ length: count }, (_, index): AgentRow => ({
    id: `agent-${String(index)}`,
    name: `Agent ${String(index).padStart(3, "0")}`,
    scope: { kind: "project", projectId: "crowd" },
    ...(index === 0 ? { isDefault: true } : {}),
  })),
  avatar: { initial: "C", tone: 1 },
  id: "crowd",
  name: "Crowd",
  sessions: [],
  unread: 0,
});

describe("ProjectList", () => {
  it("counts the Projects the Node listed", () => {
    const html = renderToStaticMarkup(
      <ProjectList nav={{}} projects={PREVIEW_DATA.projects} />,
    );
    expect(html).toContain(`>${String(PREVIEW_DATA.projects.length)}</span>`);
    expect(html).not.toContain("Couldn&#x27;t load the Projects.");
  });

  it("shows a dash and says the list did not load, never Projects 0", () => {
    const html = renderToStaticMarkup(<ProjectList nav={{}} />);
    expect(html).toContain(">—</span>");
    expect(html).not.toContain(">0</span>");
    expect(html).toContain("Couldn&#x27;t load the Projects.");
    expect(html).not.toContain("No Project matches.");
  });

  it("lists 5 of a Project's 100 Agents, then Show all 100", () => {
    const html = renderToStaticMarkup(
      <ProjectList
        nav={{ active: { kind: "project", projectId: "crowd" } }}
        projects={[crowded(100)]}
      />,
    );
    expect(html.match(/data-rail-agent=/gu)?.length).toBe(5);
    expect(html).toContain("Show all 100");
    expect(html).toContain("New Agent");
    expect(html).toMatch(
      /aria-haspopup="menu"[^>]*role="treeitem"[^>]*>.*?Agent 000/u,
    );
    expect(html).toMatch(
      /<button[^>]*aria-hidden="true"[^>]*tabindex="-1"[^>]*title="Actions for Agent 000"/u,
    );
  });

  it("lists a Project with 5 Agents whole, with no Show all", () => {
    const html = renderToStaticMarkup(
      <ProjectList
        nav={{ active: { kind: "project", projectId: "crowd" } }}
        projects={[crowded(5)]}
      />,
    );
    expect(html.match(/data-rail-agent=/gu)?.length).toBe(5);
    expect(html).not.toContain("Show all");
  });
});

describe("a Project's Sessions in the rail", () => {
  it("lists 7 of a Project's 9 active Sessions, keeps the open one, then All", () => {
    const [first] = PREVIEW_DATA.projects.flatMap(({ sessions }) => sessions);
    if (first === undefined) throw new Error("The fixture has no Session.");
    const sessions = Array.from({ length: 10 }, (_, index) => ({
      ...first,
      id: `s${String(index)}`,
      status:
        (["needs-you", "failed", "unread"] as const)[index % 3] ?? first.status,
      ...(index === 9 ? { archived: true as const } : {}),
    }));
    const html = renderToStaticMarkup(
      <ProjectList
        nav={{
          active: { kind: "project", projectId: "crowd", sessionId: "s8" },
          hrefOf: (target) =>
            target.kind === "project" && target.sessionId !== undefined
              ? `/p/${target.projectId}/s/${target.sessionId}`
              : `/p/crowd`,
        }}
        projects={[{ ...crowded(1), sessions }]}
      />,
    );
    const shown = [...html.matchAll(/data-rail-session="(s\d)"/gu)].map(
      ([, id]) => id,
    );
    expect(shown).toEqual(["s0", "s1", "s2", "s3", "s4", "s5", "s6", "s8"]);
    expect(html.match(/aria-current="page"/gu)?.length).toBe(1);
    expect(html).toMatch(/aria-current="page"[^>]*href="\/p\/crowd\/s\/s8"/u);
    expect(html).toContain(`title="${first.title}"`);
    expect(html).toContain('href="/p/crowd?panel=home"');
    expect(html).toContain("All 9 Sessions");
    ["Needs you", "Failed", "Unread"].forEach((label) => {
      expect(html).toContain(`aria-label="${label}"`);
    });
  });
});
