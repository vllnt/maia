import { describe, expect, it } from "vitest";

import type { AgentRow, PickerExecutor } from "../..";

import {
  agentsForProject,
  createRefusalOf,
  DEFAULT_CRON,
  draftOf,
  draftProblemOf,
  draftScheduleWordsOf,
  instantOf,
  localTimezoneOf,
  type RoutineDraft,
  withProject,
} from "./draft";

const AGENTS: readonly AgentRow[] = [
  {
    id: "agent_helper",
    name: "Helper",
    scope: { kind: "project", projectId: "web" },
  },
  {
    id: "agent_manager",
    isDefault: true,
    name: "Manager",
    scope: { kind: "project", projectId: "web" },
  },
  {
    id: "agent_shared",
    name: "Shared",
    scope: { kind: "workspace", projectIds: ["web", "api"] },
  },
  {
    id: "agent_other",
    name: "Other",
    scope: { kind: "project", projectId: "docs" },
  },
];

const EXECUTORS: readonly PickerExecutor[] = [
  {
    efforts: [],
    glyph: "alpha",
    id: "executor-one",
    label: "Executor A",
    models: [],
  },
];

const RUNNERS = { agents: AGENTS, executors: EXECUTORS };

const fresh = (projectId?: string) =>
  draftOf({
    agents: AGENTS,
    executors: EXECUTORS,
    timezone: "Europe/Paris",
    ...(projectId === undefined ? {} : { projectId }),
  });

const complete: RoutineDraft = {
  ...fresh("web"),
  name: "Nightly triage",
  prompt: "Triage the new issues.",
};

describe("a New Routine draft", () => {
  it("starts in the page's Project with its manager, weekdays at 09:00 in the browser's zone", () => {
    const draft = fresh("web");
    expect(draft.projectId).toBe("web");
    expect(draft.runner).toEqual({ agentId: "agent_manager", kind: "agent" });
    expect(draft.scheduleKind).toBe("cron");
    expect(draft.cron).toBe(DEFAULT_CRON);
    expect(draftScheduleWordsOf(draft)).toBe(
      "Every weekday at 09:00, Europe/Paris",
    );
  });

  it("starts with no Project at the Workspace's level, and asks for one first", () => {
    const draft = { ...fresh(), name: "Check", prompt: "Check" };
    expect(draft.projectId).toBe("");
    // A Project with no Agent of its own runs on the first executor.
    expect(draft.runner).toEqual({
      executor: "executor-one",
      kind: "executor",
    });
    expect(draftProblemOf(draft)).toBe("Pick the Project the Routine runs in.");
  });

  it("offers the Agents that serve the Project, its manager first", () => {
    expect(agentsForProject(AGENTS, "web").map(({ id }) => id)).toEqual([
      "agent_manager",
      "agent_helper",
      "agent_shared",
    ]);
    expect(agentsForProject(AGENTS, "api").map(({ id }) => id)).toEqual([
      "agent_shared",
    ]);
  });

  it("keeps an Agent that serves the new Project and swaps one that does not", () => {
    const shared = {
      ...complete,
      runner: { agentId: "agent_shared", kind: "agent" as const },
    };
    expect(withProject(shared, "api", RUNNERS).runner).toEqual(shared.runner);
    const moved = withProject(
      { ...complete, mode: "continue" },
      "docs",
      RUNNERS,
    );
    expect(moved.runner).toEqual({ agentId: "agent_other", kind: "agent" });
    expect(moved.mode).toBe("new");
    expect(moved.projectId).toBe("docs");
  });

  it("names what still blocks a preview, one field at a time", () => {
    expect(draftProblemOf(complete)).toBeUndefined();
    expect(draftProblemOf({ ...complete, name: " " })).toBe(
      "Name the Routine.",
    );
    expect(draftProblemOf({ ...complete, prompt: "" })).toBe(
      "Write what each run asks.",
    );
    expect(
      draftProblemOf({
        ...complete,
        mode: "continue",
        runner: { executor: "executor-one", kind: "executor" },
      }),
    ).toMatch(/Only an Agent's chat can carry on/u);
    expect(draftProblemOf({ ...complete, at: "", scheduleKind: "once" })).toBe(
      "Pick a date and time.",
    );
    expect(
      draftProblemOf({
        ...complete,
        event: "session.completed",
        precheck: "/bin/sh check.sh",
        scheduleKind: "event",
      }),
    ).toMatch(/An event Routine takes no precheck/u);
  });
});

describe("a draft's schedule in words", () => {
  it("says each kind beside its inputs, or what is missing", () => {
    expect(
      draftScheduleWordsOf({
        ...complete,
        cron: "30 7 * * 1",
        timezone: "UTC",
      }),
    ).toBe("Every Monday at 07:30, UTC");
    expect(draftScheduleWordsOf({ ...complete, cron: "*/20 * * * *" })).toBe(
      "Cron */20 * * * *, Europe/Paris",
    );
    expect(
      draftScheduleWordsOf({
        ...complete,
        everyMinutes: "120",
        scheduleKind: "interval",
      }),
    ).toBe("Every 2 hours, starting now");
    expect(
      draftScheduleWordsOf({
        ...complete,
        everyMinutes: "0",
        scheduleKind: "interval",
      }),
    ).toBe("Type the minutes between fires");
    expect(
      draftScheduleWordsOf({
        ...complete,
        event: "session.completed",
        scheduleKind: "event",
      }),
    ).toBe("When session.completed");
    const at = instantOf("2026-12-01T09:30") ?? "";
    expect(
      draftScheduleWordsOf({
        ...complete,
        at: "2026-12-01T09:30",
        scheduleKind: "once",
      }),
    ).toBe(`Once on ${at.slice(0, 10)} at ${at.slice(11, 16)} UTC`);
  });

  it("reads a local date and time as the instant it names, and nothing else as one", () => {
    expect(instantOf("2026-12-01T09:30")).toBe(
      new Date("2026-12-01T09:30").toISOString(),
    );
    expect(instantOf("")).toBeUndefined();
    expect(instantOf("tomorrow")).toBeUndefined();
  });

  it("falls back to UTC when the browser names no time zone", () => {
    expect(
      localTimezoneOf(() => ({
        ...new Intl.DateTimeFormat().resolvedOptions(),
        timeZone: "",
      })),
    ).toBe("UTC");
    expect(
      localTimezoneOf(() => {
        throw new Error("No Intl.");
      }),
    ).toBe("UTC");
  });
});

describe("a create's refusal", () => {
  it("says the Node's codes in plain words with the Node's own folded under them", () => {
    expect(
      createRefusalOf({
        code: "routine_limit_reached",
        text: "Project project_web already has 20 routines; disable one first.",
      }),
    ).toEqual({
      detail: "Project project_web already has 20 routines; disable one first.",
      text: "This Project holds as many Routines as the Node allows. Disable one, then try again.",
    });
    expect(
      createRefusalOf({
        code: "routine_interval_too_short",
        text: "Too short.",
      }).text,
    ).toMatch(/fires too often/u);
  });

  it("keeps any other failure as it reads, with nothing folded", () => {
    expect(
      createRefusalOf({ code: "storage_conflict", text: "Read it again." }),
    ).toEqual({ text: "Read it again." });
    expect(createRefusalOf({ text: "The Node did not answer." })).toEqual({
      text: "The Node did not answer.",
    });
  });
});
