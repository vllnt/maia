import { describe, expect, it } from "vitest";

import { SCREENS } from "../../../preview-shell/settings";
import type { LiveSnapshot } from "../..";

import { firstPageIn, firstPageOf, opensNewSession } from "./first-page";

const notDismissed = () => false;
const dismissed = () => true;

const live: LiveSnapshot = {
  byProject: new Map(),
  containers: [
    { id: "workspace_labs", name: "Labs", projectIds: ["project_web"] },
  ],
  projects: [{ id: "project_web", name: "Web" }],
  readAt: 0,
};

describe("opensNewSession", () => {
  it("reads New Session from the address's open parameter alone", () => {
    expect(opensNewSession("?open=new-session")).toBe(true);
    expect(opensNewSession("?open=workspace")).toBe(false);
    expect(opensNewSession("")).toBe(false);
  });
});

describe("firstPageOf", () => {
  it("leaves the stand-in Workspace for the real one, keeping the address's query", () => {
    expect(
      firstPageOf(
        { atRoot: false, standIn: "/preview/w/workspace_labs" },
        { dismissed: notDismissed, search: "?x=1" },
      ),
    ).toBe("/preview/w/workspace_labs?x=1");
  });

  it("opens onboarding for a Node with no Project, unless this browser dismissed it", () => {
    expect(
      firstPageOf(
        { atRoot: true, first: "workspace_labs", projects: 0 },
        { dismissed: notDismissed, search: "" },
      ),
    ).toBe(SCREENS.onboarding.href);
    expect(
      firstPageOf(
        { atRoot: true, first: "workspace_labs", projects: 0 },
        { dismissed, search: "" },
      ),
    ).not.toBe(SCREENS.onboarding.href);
  });

  it("opens the first Workspace from the root, at New Session when the address asks", () => {
    const page = { atRoot: true, first: "workspace_labs", projects: 1 };
    const home = firstPageOf(page, { dismissed: notDismissed, search: "" });
    const fresh = firstPageOf(page, {
      dismissed: notDismissed,
      search: "?open=new-session",
    });
    expect(home).toContain("workspace_labs");
    expect(fresh).toContain("workspace_labs");
    expect(fresh).not.toBe(home);
  });

  it("goes nowhere off the root, before the Node answers, or with no Workspace", () => {
    const options = { dismissed: notDismissed, search: "" };
    expect(
      firstPageOf({ atRoot: false, first: "w", projects: 1 }, options),
    ).toBeUndefined();
    expect(firstPageOf({ atRoot: true }, options)).toBeUndefined();
    expect(firstPageOf({ atRoot: true, projects: 1 }, options)).toBeUndefined();
  });

  it("reads this browser's dismissal only from the root once the Node answered", () => {
    let reads = 0;
    const counted = () => {
      reads += 1;
      return false;
    };
    const options = { dismissed: counted, search: "" };
    firstPageOf({ atRoot: false, projects: 0 }, options);
    firstPageOf({ atRoot: true }, options);
    firstPageOf(
      { atRoot: true, projects: 0, standIn: "/preview/w/w" },
      options,
    );
    expect(reads).toBe(0);
    firstPageOf({ atRoot: true, first: "w", projects: 1 }, options);
    expect(reads).toBe(1);
  });
});

describe("firstPageIn", () => {
  it("names the Node's Projects and first Workspace once it answered, and the root alone before", () => {
    expect(firstPageIn(undefined, undefined, true)).toEqual({ atRoot: true });
    expect(firstPageIn(live, undefined, true)).toEqual({
      atRoot: true,
      first: "workspace_labs",
      projects: 1,
    });
  });
});
