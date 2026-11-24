import { describe, expect, it } from "vitest";

import { breadcrumb } from "./breadcrumb";
import {
  LATER_SECTIONS,
  projectHref,
  sectionOf,
  SECTIONS,
  sessionHref,
} from "./navigation";
import { OPERATIONS, projectSlug } from "./sidebar";

const ONE = { id: "project_one", name: "Web fixture" };

describe("the places of the app", () => {
  it("lists Sessions, Updates, Agents, Routines, Inbox, Skills, Projects & Workspaces and Settings, in that order", () => {
    expect(SECTIONS.map(({ title }) => title)).toStrictEqual([
      "Sessions",
      "Updates",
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

  it("builds Sessions and Updates now and every other place in a later slice", () => {
    expect(
      SECTIONS.filter(({ live }) => live).map(({ id }) => id),
    ).toStrictEqual(["sessions", "updates"]);
    expect(LATER_SECTIONS.map(({ id }) => id)).toStrictEqual(
      SECTIONS.slice(2).map(({ id }) => id),
    );
  });

  it("finds the place a path belongs to by its first segment", () => {
    expect(sectionOf("/sessions")?.id).toBe("sessions");
    expect(sectionOf("/updates")?.id).toBe("updates");
    expect(sectionOf("/skills/deep/path")?.id).toBe("skills");
    expect(sectionOf("/")).toBeUndefined();
    expect(sectionOf("/nowhere")).toBeUndefined();
  });
});

describe("addresses", () => {
  it("opens a Project on its major Session", () => {
    expect(projectHref("project_one")).toBe("/sessions?project=project_one");
    expect(projectHref("project/two")).toBe("/sessions?project=project%2Ftwo");
  });

  it("names the Session drilled into after the Project", () => {
    expect(sessionHref("project_one", "session_a")).toBe(
      "/sessions?project=project_one&session=session_a",
    );
    expect(sessionHref("project/two", "session b")).toBe(
      "/sessions?project=project%2Ftwo&session=session%20b",
    );
  });
});

describe("the sidebar", () => {
  it("names a Project by its slug: lower case, words joined by hyphens", () => {
    expect(projectSlug("Web fixture")).toBe("web-fixture");
    expect(projectSlug("  Maia  OS / core ")).toBe("maia-os-core");
    expect(projectSlug("---")).toBe("---");
  });

  it("lists routines, inbox and skills as the operations that have no screen yet", () => {
    expect(OPERATIONS).toStrictEqual(["routines", "inbox", "skills"]);
  });
});

describe("the top bar title", () => {
  it("is the Project's name on its major Session", () => {
    expect(breadcrumb({ fallback: "No Project", project: ONE })).toStrictEqual([
      { label: "Web fixture" },
    ]);
  });

  it("is #project › title, with the Project a link back, on a Session drilled into", () => {
    expect(
      breadcrumb({
        fallback: "No Project",
        project: ONE,
        sessionTitle: "Fix the flaky test",
      }),
    ).toStrictEqual([
      { href: "/sessions?project=project_one", label: "#web-fixture" },
      { label: "Fix the flaky test" },
    ]);
  });

  it("says why there is no Project, and links nothing", () => {
    expect(breadcrumb({ fallback: "No Project" })).toStrictEqual([
      { label: "No Project" },
    ]);
  });
});
