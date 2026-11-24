import { describe, expect, it } from "vitest";

import type { SessionRow } from "../sessions";

import { breadcrumb } from "./breadcrumb";
import { LATER_SECTIONS, projectHref, sectionOf, SECTIONS } from "./navigation";
import {
  OPERATIONS,
  projectSlug,
  SESSIONS_SHOWN,
  sidebarProjects,
  visibleSessions,
} from "./sidebar";

const ONE = { id: "project_one", name: "Web fixture" };
const TWO = { id: "project/two", name: "Second" };

const row = (id: string, title = id): SessionRow => ({
  id,
  state: "Running",
  title,
  tone: "success",
  updatedAt: "2026-11-23T08:00:00.000Z",
  updatedLabel: "2026-11-23 08:00 UTC",
});

const many = (count: number) =>
  Array.from({ length: count }, (_unused, index) =>
    row(`session_${String(index)}`),
  );

describe("the places of the app", () => {
  it("lists Sessions, Agents, Routines, Inbox, Skills, Projects & Workspaces and Settings, in that order", () => {
    expect(SECTIONS.map(({ title }) => title)).toStrictEqual([
      "Sessions",
      "Agents",
      "Routines",
      "Inbox",
      "Skills",
      "Projects & Workspaces",
      "Settings",
    ]);
  });

  it("gives each place its own path, named by its id", () => {
    expect(SECTIONS.map(({ href }) => href)).toStrictEqual(
      SECTIONS.map(({ id }) => `/${id}`),
    );
    expect(new Set(SECTIONS.map(({ id }) => id)).size).toBe(SECTIONS.length);
  });

  it("builds Sessions now and every other place in a later slice", () => {
    expect(
      SECTIONS.filter(({ live }) => live).map(({ id }) => id),
    ).toStrictEqual(["sessions"]);
    expect(LATER_SECTIONS.map(({ id }) => id)).toStrictEqual(
      SECTIONS.slice(1).map(({ id }) => id),
    );
  });

  it("finds the place a path belongs to by its first segment", () => {
    expect(sectionOf("/sessions")?.id).toBe("sessions");
    expect(sectionOf("/skills/deep/path")?.id).toBe("skills");
    expect(sectionOf("/")).toBeUndefined();
    expect(sectionOf("/nowhere")).toBeUndefined();
  });
});

describe("the sidebar", () => {
  it("names a Project by its slug: lower case, words joined by hyphens", () => {
    expect(projectSlug("Web fixture")).toBe("web-fixture");
    expect(projectSlug("  Maia  OS / core ")).toBe("maia-os-core");
    expect(projectSlug("---")).toBe("---");
  });

  it("opens every Project row, and every Session row, on the Sessions of that Project", () => {
    const [one, two] = sidebarProjects({
      activeId: TWO.id,
      projects: [ONE, TWO],
      sessions: new Map([[ONE.id, [row("session_a", "Fix the test")]]]),
    });
    expect(one).toStrictEqual({
      current: false,
      href: "/sessions?project=project_one",
      id: "project_one",
      sessions: [
        {
          href: "/sessions?project=project_one",
          id: "session_a",
          state: "Running",
          title: "Fix the test",
          tone: "success",
        },
      ],
      slug: "web-fixture",
    });
    expect(two?.current).toBe(true);
    expect(two?.href).toBe(projectHref(TWO.id));
    expect(two?.href).toBe("/sessions?project=project%2Ftwo");
    expect(two?.sessions).toStrictEqual([]);
  });

  it("lists no Project while the Node lists none", () => {
    expect(
      sidebarProjects({ projects: [], sessions: new Map() }),
    ).toStrictEqual([]);
  });

  it("shows the first few Sessions and counts the rest behind N more", () => {
    const sessions = sidebarProjects({
      projects: [ONE],
      sessions: new Map([[ONE.id, many(SESSIONS_SHOWN + 3)]]),
    })[0]?.sessions;
    if (sessions === undefined) throw new Error("The Project is missing.");
    const folded = visibleSessions(sessions, false);
    expect(folded.shown).toHaveLength(SESSIONS_SHOWN);
    expect(folded.hidden).toBe(3);
    const widened = visibleSessions(sessions, true);
    expect(widened.shown).toHaveLength(SESSIONS_SHOWN + 3);
    expect(widened.hidden).toBe(0);
  });

  it("hides nothing for a Project of a few Sessions", () => {
    const sessions = sidebarProjects({
      projects: [ONE],
      sessions: new Map([[ONE.id, many(2)]]),
    })[0]?.sessions;
    expect(visibleSessions(sessions ?? [], false).hidden).toBe(0);
  });

  it("lists routines, inbox and skills as the operations that have no screen yet", () => {
    expect(OPERATIONS).toStrictEqual(["routines", "inbox", "skills"]);
  });
});

describe("the breadcrumb", () => {
  it("is the Project, as a link to its Sessions, then the page", () => {
    expect(
      breadcrumb({ fallback: "No Project", project: ONE, title: "Sessions" }),
    ).toStrictEqual([
      { href: "/sessions?project=project_one", label: "#web-fixture" },
      { label: "Sessions" },
    ]);
  });

  it("says why there is no Project, and links nothing", () => {
    expect(
      breadcrumb({ fallback: "No Project", title: "Sessions" }),
    ).toStrictEqual([{ label: "No Project" }, { label: "Sessions" }]);
  });
});
