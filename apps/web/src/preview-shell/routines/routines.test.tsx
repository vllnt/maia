import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { routinesMockOf } from "../testing/settings-access";
import { PREVIEW_DATA } from "../testing/workspace";

import { RoutinesPage } from "./routines";
import { RoutineBoardProvider } from "./store";

const PROJECTS = PREVIEW_DATA.projects.map(({ id, name }) => ({ id, name }));

const pageOf = () =>
  renderToStaticMarkup(
    <RoutineBoardProvider base={routinesMockOf()}>
      <RoutinesPage
        agents={PREVIEW_DATA.agents ?? []}
        projects={PROJECTS}
        workspaceId="home"
      />
    </RoutineBoardProvider>,
  );

describe("RoutinesPage", () => {
  it("lists every Project's Routines, linked at the Workspace's level, with the filter on All Projects", () => {
    const html = pageOf();
    expect(html).toContain("Nightly build check");
    expect(html).toContain("Triage new feedback");
    expect(html).toContain('href="/preview/w/home/routines/routine-triage"');
    expect(html).toMatch(/Run history<span[^>]*>7<\/span>/u);
    expect(html).toMatch(/<option value="" selected="">All Projects/u);
    expect(html).toContain('<option value="pantry">');
  });

  it("offers New Routine in the header and in the empty state when the page can create one", () => {
    const creating = {
      executors: [],
      onCreated: vi.fn(),
      onOpenChange: vi.fn(),
      open: false,
    };
    const empty = renderToStaticMarkup(
      <RoutineBoardProvider>
        <RoutinesPage agents={[]} creating={creating} projects={PROJECTS} />
      </RoutineBoardProvider>,
    );
    expect(empty.match(/>New Routine<\/button>/gu)).toHaveLength(2);
    expect(empty).toContain("No Routines yet. A Routine runs an Agent");
    // Without a way to create one, the page offers none.
    expect(pageOf()).not.toContain(">New Routine<");
  });
});
