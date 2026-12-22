import { sessionEffortLevels } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import { describe, expect, it } from "vitest";

import type { AgentRow, PreviewData } from "../..";
import { DEFAULT_AGENT_NAME, PREVIEW_DATA } from "../../testing/workspace";

import {
  commandSessionOf,
  type ConversationRef,
  conversationSessionOf,
  MANAGER_LINE,
  subjectOf,
} from "./lookup";

const AGENTS = [PREVIEW_DATA.assistant, ...(PREVIEW_DATA.agents ?? [])].flatMap(
  (agent) => (agent === undefined ? [] : [agent]),
);

const CHILDREN = (PREVIEW_DATA.conversations.pantry ?? []).flatMap((message) =>
  message.kind === "child-session" ? [message.session.id] : [],
);

describe("commandSessionOf", () => {
  it("names a shown Session whose executor the data names", () => {
    expect(commandSessionOf(PREVIEW_DATA, "pantry-barcode")).toBe(
      "pantry-barcode",
    );
  });

  it("names none for a Session without an executor, an unknown one or none", () => {
    const data: PreviewData = {
      ...PREVIEW_DATA,
      projects: PREVIEW_DATA.projects.map((project) => ({
        ...project,
        sessions: project.sessions.map((session) => {
          if (session.id !== "pantry-barcode") return session;
          const { executorId: _executorId, ...recordOnly } = session;
          return recordOnly;
        }),
      })),
    };
    expect(commandSessionOf(data, "pantry-barcode")).toBeUndefined();
    expect(commandSessionOf(PREVIEW_DATA, "session_none")).toBeUndefined();
    expect(commandSessionOf(PREVIEW_DATA)).toBeUndefined();
  });
});

describe("conversationSessionOf", () => {
  it("names the Session each chat shows: its own, an Agent's home, a Project's manager", () => {
    const data: PreviewData = {
      ...PREVIEW_DATA,
      projects: PREVIEW_DATA.projects.map((project) =>
        project.id === "pantry"
          ? { ...project, managerSessionId: "session_manager" }
          : project,
      ),
    };
    expect(
      conversationSessionOf(data, { kind: "session", sessionId: "session_a" }),
    ).toBe("session_a");
    expect(
      conversationSessionOf(data, { agentId: "agent-release", kind: "agent" }),
    ).toBe("agent-release-home");
    expect(
      conversationSessionOf(data, { kind: "project", projectId: "pantry" }),
    ).toBe("session_manager");
  });

  it("names none before a chat's first message starts its Session, nor for a new Session", () => {
    expect(
      conversationSessionOf(PREVIEW_DATA, {
        kind: "project",
        projectId: "ledger",
      }),
    ).toBeUndefined();
    expect(
      conversationSessionOf(PREVIEW_DATA, { kind: "new", projectId: "pantry" }),
    ).toBeUndefined();
    expect(
      conversationSessionOf(PREVIEW_DATA, {
        agentId: "agent-none",
        kind: "agent",
      }),
    ).toBeUndefined();
  });
});

describe("subjectOf a Project", () => {
  it("reads the manager conversation, its picker and its mark", () => {
    const subject = subjectOf(PREVIEW_DATA, {
      kind: "project",
      projectId: "pantry",
    });
    expect(subject?.key).toBe("project:pantry");
    expect(subject?.title).toBe("Pantry");
    expect(subject?.messages.length).toBeGreaterThan(0);
    expect(subject?.picker.changeable).toEqual({ effort: true });
    expect(subject?.mark).toEqual({ initial: "P", kind: "initial" });
    expect(subject?.turn).toEqual({ kind: "idle" });
    expect(subject?.target).toBeUndefined();
  });

  it("shows an empty Project with no messages", () => {
    const subject = subjectOf(PREVIEW_DATA, {
      kind: "project",
      projectId: "ledger",
    });
    expect(subject?.messages).toEqual([]);
    expect(subject?.emptyHeading).toBe("Ledger");
    expect(subject?.emptyLine).toBe(MANAGER_LINE);
  });

  it.each(["pantry", "harbor", "sample-app"])(
    "offers three or four chips and the waiting Sessions of %s",
    (projectId) => {
      const subject = subjectOf(PREVIEW_DATA, { kind: "project", projectId });
      expect(subject?.suggestions.length).toBeGreaterThanOrEqual(3);
      expect(subject?.suggestions.length).toBeLessThanOrEqual(4);
      expect(subject?.waiting.length).toBeGreaterThan(0);
    },
  );

  it("lists only Sessions that wait on the person", () => {
    const subject = subjectOf(PREVIEW_DATA, {
      kind: "project",
      projectId: "pantry",
    });
    expect(subject?.waiting).toEqual([
      {
        executor: "alpha",
        id: "pantry-sync",
        line: "Asked you a question",
        title: "Fix the sync retry on slow networks",
        tone: "needs-you",
      },
    ]);
  });
});

describe("subjectOf running children", () => {
  it.each([
    ["sample-app", ["sample-app-time-line"]],
    ["pantry", []],
    ["ledger", []],
  ])("lists the running child Sessions of %s", (projectId, running) => {
    expect(
      subjectOf(PREVIEW_DATA, { kind: "project", projectId })?.running,
    ).toEqual(running);
  });

  it("leaves out a child that is paused for usage limits", () => {
    const subject = subjectOf(PREVIEW_DATA, {
      kind: "project",
      projectId: "pantry",
    });
    expect(subject?.running).not.toContain("pantry-store-text");
  });

  it("lists none for a Session or a new chat", () => {
    expect(
      subjectOf(PREVIEW_DATA, {
        kind: "session",
        sessionId: "sample-app-time-line",
      })?.running,
    ).toEqual([]);
    expect(
      subjectOf(PREVIEW_DATA, { kind: "new", projectId: "sample-app" })
        ?.running,
    ).toEqual([]);
  });
});

describe("subjectOf a new Session", () => {
  const subject = subjectOf(PREVIEW_DATA, { kind: "new", projectId: "pantry" });

  it("starts empty on the default picker", () => {
    expect(subject?.key).toBe("new:pantry");
    expect(subject?.messages).toEqual([]);
    expect(subject?.picker).toBe(PREVIEW_DATA.picker);
  });

  it("asks what to work on and addresses the new Session it starts, not the Project's manager", () => {
    expect(subject?.emptyHeading).toBe("What should we work on in Pantry?");
    expect(subject?.target).toBe("Pantry");
    expect(subject?.emptyLine).toContain("manager does not receive it");
    expect(subject?.targetId).toBe("pantry");
  });

  it("offers the Project's chips and its waiting Sessions", () => {
    expect(subject?.suggestions.length).toBeGreaterThanOrEqual(3);
    expect(subject?.waiting.map(({ id }) => id)).toEqual(["pantry-sync"]);
  });

  it("lists a failed Session among the waiting ones, by the rule every count uses", () => {
    const projects = PREVIEW_DATA.projects.map((project) => {
      const [first] = project.sessions;
      return project.id !== "pantry" || first === undefined
        ? project
        : {
            ...project,
            sessions: [
              { ...first, id: "pantry-failed", status: "failed" as const },
              ...project.sessions,
            ],
          };
    });
    const failed = subjectOf(
      { ...PREVIEW_DATA, projects },
      { kind: "project", projectId: "pantry" },
    );
    expect(failed?.waiting.map(({ id }) => id)).toContain("pantry-failed");
  });
});

/** An open request for a secret from one Session. */
const secretAsked = (id: string, sessionId: string, secretName: string) => ({
  at: "2026-12-05T12:00:00.000Z",
  id,
  kind: "secret_request" as const,
  revision: "1",
  secretName,
  sessionId,
});

describe("subjectOf a Session", () => {
  it("names the Session as the message target and carries its turn", () => {
    const subject = subjectOf(PREVIEW_DATA, {
      kind: "session",
      sessionId: "pantry-sync",
    });
    expect(subject?.target).toBe("Fix the sync retry on slow networks");
    expect(subject?.targetId).toBeUndefined();
    expect(subject?.mark).toEqual({
      executor: "alpha",
      executorId: EXECUTOR_IDS.claudeCode,
      kind: "executor",
    });
    expect(subject?.turn.kind).toBe("question");
    expect(subject?.messages.length).toBeGreaterThan(0);
  });

  it("names the secrets it asked for that wait on the person, and none of another Session's", () => {
    const data: PreviewData = {
      ...PREVIEW_DATA,
      inbox: [
        secretAsked("inbox_a", "pantry-sync", "API_TOKEN"),
        secretAsked("inbox_b", "harbor-token", "DEPLOY_KEY"),
      ],
    };
    const of = (sessionId: string) =>
      subjectOf(data, { kind: "session", sessionId })?.secretNames;
    expect(of("pantry-sync")).toStrictEqual(["API_TOKEN"]);
    expect(of("pantry-store-text")).toBeUndefined();
  });

  it("gives the waiting question two options and a recommended one", () => {
    const turn = subjectOf(PREVIEW_DATA, {
      kind: "session",
      sessionId: "pantry-sync",
    })?.turn;
    if (turn?.kind !== "question") throw new Error("expected a question");
    expect(turn.options?.map(({ id }) => id)).toEqual([
      "two-minutes",
      "until-back",
    ]);
    expect(turn.recommended).toBe("two-minutes");
  });

  it.each([
    ["harbor-token", "failed"],
    ["pantry-store-text", "paused"],
    ["sample-app-time-line", "working"],
  ])("carries the turn of %s as %s", (sessionId, kind) => {
    expect(
      subjectOf(PREVIEW_DATA, { kind: "session", sessionId })?.turn.kind,
    ).toBe(kind);
  });

  it.each(CHILDREN)(
    "opens the child Session %s with a transcript",
    (sessionId) => {
      expect(
        subjectOf(PREVIEW_DATA, { kind: "session", sessionId })?.messages
          .length,
      ).toBeGreaterThan(0);
    },
  );
});

describe("subjectOf an Agent", () => {
  it("heads an empty chat with the Agent's name, its scope and its chips", () => {
    const subject = subjectOf(PREVIEW_DATA, {
      agentId: "agent-budget",
      kind: "agent",
    });
    expect(subject?.emptyHeading).toBe("Chat with Budget reviewer");
    expect(subject?.scope).toBe("Project: Harbor");
    expect(subject?.messages).toEqual([]);
  });

  it("greets in the Agent's own words", () => {
    const subject = subjectOf(PREVIEW_DATA, {
      agentId: "agent-budget",
      kind: "agent",
    });
    expect(subject?.emptyLine).toBe(
      "Hi, I'm Budget reviewer. I review spending and flag costs that jump.",
    );
  });

  it("reads the home Session's messages and a Workspace scope", () => {
    const subject = subjectOf(PREVIEW_DATA, {
      agentId: "agent-release",
      kind: "agent",
    });
    expect(subject?.scope).toBe("Workspace");
    expect(subject?.messages.length).toBeGreaterThan(0);
  });

  it("starts the chat's picker on the executor the Agent runs on until its home Session is read", () => {
    const other = (PREVIEW_DATA.pickerOptions?.executors ?? []).find(
      ({ id }) => id !== PREVIEW_DATA.picker.executor,
    );
    if (other === undefined) throw new Error("The mock offers one executor.");
    const withSetup = (agent: AgentRow): AgentRow =>
      agent.id === "agent-budget"
        ? { ...agent, setup: { executor: other.id, model: "small" } }
        : agent;
    const seeded: PreviewData = {
      ...PREVIEW_DATA,
      ...(PREVIEW_DATA.agents === undefined
        ? {}
        : { agents: PREVIEW_DATA.agents.map(withSetup) }),
      pickers: {},
      projects: PREVIEW_DATA.projects.map((project) => ({
        ...project,
        ...(project.agents === undefined
          ? {}
          : { agents: project.agents.map(withSetup) }),
      })),
    };
    const ref = { agentId: "agent-budget", kind: "agent" } as const;
    expect(subjectOf(seeded, ref)?.picker).toEqual({
      ...PREVIEW_DATA.picker,
      effort: "",
      executor: other.id,
      model: "small",
    });
    const budget = AGENTS.find(({ id }) => id === "agent-budget");
    const home = budget?.homeSessionId ?? "agent-budget";
    const read = { ...PREVIEW_DATA.picker, model: "read" };
    expect(
      subjectOf({ ...seeded, pickers: { [home]: read } }, ref)?.picker,
    ).toBe(read);
  });

  it("finds the Workspace's default Agent by its one name", () => {
    expect(
      subjectOf(PREVIEW_DATA, { agentId: "agent-assistant", kind: "agent" })
        ?.title,
    ).toBe(DEFAULT_AGENT_NAME);
  });

  it.each(AGENTS.map(({ id, suggestions }) => [id, suggestions]))(
    "offers two to four chips on %s",
    (_id, suggestions) => {
      expect(suggestions?.length).toBeGreaterThanOrEqual(2);
      expect(suggestions?.length).toBeLessThanOrEqual(4);
    },
  );

  it.each(AGENTS.map(({ about, id }) => [id, about]))(
    "has a one-line job on %s",
    (_id, about) => {
      expect(about).toMatch(/^I .+\.$/u);
    },
  );
});

describe("subjectOf an unknown reference", () => {
  it.each<ConversationRef>([
    { kind: "project", projectId: "nope" },
    { kind: "new", projectId: "nope" },
    { kind: "session", sessionId: "nope" },
    { agentId: "nope", kind: "agent" },
  ])("returns nothing for %j", (ref) => {
    expect(subjectOf(PREVIEW_DATA, ref)).toBeUndefined();
  });
});

describe("the mock picker options", () => {
  it.each(PREVIEW_DATA.pickerOptions?.executors ?? [])(
    "lists the protocol's effort levels for $id",
    (executor) => {
      expect(executor.efforts).toEqual(sessionEffortLevels(executor.id));
    },
  );

  it.each([
    ["the default", PREVIEW_DATA.picker],
    ...Object.entries(PREVIEW_DATA.pickers ?? {}),
  ])("uses an offered executor in the picker of %s", (_name, picker) => {
    const ids = (PREVIEW_DATA.pickerOptions?.executors ?? []).map(
      ({ id }) => id,
    );
    expect(ids).toContain(picker.executor);
  });
});
