import { describe, expect, it } from "vitest";

import type { Loadable, ProjectsView } from "../../../preview-shell/onboarding";
import { BLOCKED } from "../view";

import { keptThroughBusy, type OnboardingReading } from "./reads";
import { onboardingFactsOf, projectsOf, withPending } from "./screens";

const BUSY = { busy: true, ok: false, text: "Refreshing…" } as const;
const OFFLINE = {
  ok: false,
  text: "The Node did not answer. Check that it is running.",
} as const;

const PROJECT = {
  createdAt: "2026-11-23T08:00:00.000Z",
  id: "project_one",
  name: "One",
  revision: "1",
  schemaVersion: 1,
  updatedAt: "2026-11-23T08:00:00.000Z",
} as const;

/** A reading whose parts all failed as `failed`, with the Projects part `projects`. */
const readingWith = (
  failed: typeof BUSY | typeof OFFLINE,
  projects: OnboardingReading["projects"] = failed,
): OnboardingReading => ({
  connections: failed,
  detected: failed,
  discovery: failed,
  harnesses: failed,
  now: 0,
  projects,
  remote: failed,
});

const view = (
  projects: ProjectsView["projects"],
  suggestions: ProjectsView["suggestions"] = [],
): Loadable<ProjectsView> => ({
  status: "ready",
  value: { projects, suggestions, worktrees: BLOCKED.worktrees },
});

describe("withPending", () => {
  it("shows a sent registration at once and hides its suggestion", () => {
    const merged = withPending(
      view([{ id: "p1", name: "one" }], [{ name: "app", path: "/code/app" }]),
      [
        {
          id: "pending:/code/app",
          name: "app",
          path: "/code/app",
          pending: true,
        },
      ],
    );
    expect(merged).toEqual(
      view([
        { id: "p1", name: "one" },
        {
          id: "pending:/code/app",
          name: "app",
          path: "/code/app",
          pending: true,
        },
      ]),
    );
  });

  it("keeps one row once the Node's own list holds the Project", () => {
    const listed = view([{ id: "p2", name: "app", path: "/code/app" }]);
    expect(
      withPending(listed, [{ id: "p2", name: "app", path: "/code/app" }]),
    ).toEqual(listed);
  });

  it("leaves a read that is not answered as it is", () => {
    const loading = { status: "loading" } as const;
    expect(
      withPending(loading, [{ id: "x", name: "x", path: "/x", pending: true }]),
    ).toBe(loading);
  });
});

describe("onboarding through a busy Node (HTTP 429)", () => {
  it("keeps a part the Node turned away as busy from the reading before", () => {
    const shown = readingWith(OFFLINE, { ok: true, value: [PROJECT] });
    const next = keptThroughBusy(shown, readingWith(BUSY));
    expect(next.projects).toEqual({ ok: true, value: [PROJECT] });
    // A Node that did not answer is no busy Node: the step says so.
    expect(keptThroughBusy(shown, readingWith(OFFLINE)).projects).toEqual(
      OFFLINE,
    );
  });

  it("waits on a busy part with no answer yet instead of saying the Node did not answer", () => {
    expect(
      projectsOf({ status: "ready", value: readingWith(BUSY) }).status,
    ).toBe("loading");
    expect(
      projectsOf({ status: "ready", value: readingWith(OFFLINE) }),
    ).toEqual({ status: "failed", text: OFFLINE.text });
  });

  it("counts no Projects it did not read: unknown, never 0", () => {
    expect(
      onboardingFactsOf({ status: "ready", value: readingWith(BUSY) }).projects,
    ).toBeUndefined();
    expect(onboardingFactsOf({ status: "loading" })).toEqual({});
    expect(
      onboardingFactsOf({
        status: "ready",
        value: readingWith(BUSY, { ok: true, value: [PROJECT] }),
      }).projects,
    ).toBe(1);
  });
});
