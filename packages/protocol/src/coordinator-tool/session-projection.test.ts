import { describe, expect, it } from "vitest";

import { SESSION_ROLE_OPERATIONS } from "../session-guard/index.js";
import { sessionToolsShowResultSchema } from "../session-tool/index.js";

import { workerToolDefinitions } from "./registry.js";
import {
  type SessionToolFacts,
  showSessionTools,
} from "./session-projection.js";

const worker: SessionToolFacts = {
  canCreateChild: false,
  children: 0,
  liveChildren: 0,
  manager: false,
  project: true,
  relists: true,
  role: "worker",
};
const manager: SessionToolFacts = {
  ...worker,
  canCreateChild: true,
  manager: true,
  role: "orchestrator",
};

const CORE = ["context_show", "session_tools_show"];
const DEFAULT = [
  ...CORE,
  "inbox_post",
  "secret_http",
  "secret_reference",
  "secret_request",
].toSorted();
const PROJECT = ["project_knowledge_search", "session_list", "session_search"];
/** The Page tools an orchestrator holds; a worker holds every one but archive, create and move. */
const PAGES = [
  "project_page_archive",
  "project_page_create",
  "project_page_history",
  "project_page_list",
  "project_page_move",
  "project_page_patch",
  "project_page_restore",
  "project_page_show",
];
const SPAWN = ["session_create"];
const CHILDREN = [
  "approval_list",
  "approval_respond",
  "approval_show",
  "session_show",
  "session_start",
  "session_stop",
  "turn_send",
  "turn_show",
];

const sorted = (names: readonly string[]): string[] => [...names].toSorted();
const shown = (facts: SessionToolFacts) =>
  sorted(showSessionTools(facts).tools);
const offered = (facts: SessionToolFacts) =>
  showSessionTools(facts).offered.map(({ group }) => group);

describe("the tools the Node shows each kind of Session", () => {
  it("starts a Session of a Project with inbox and secrets loaded alongside core", () => {
    expect(shown(worker)).toEqual(DEFAULT);
    expect(offered(worker)).toEqual([
      "board",
      "browser",
      "fork",
      "goals",
      "mailbox",
      "pages",
      "project",
      "pulls",
      "routines",
      "runtime",
      "triggers",
    ]);
  });

  it("offers every Session of a Project its own goal through goal_list, a worker that tool alone, and none without a Project before a child", () => {
    expect(
      showSessionTools(worker).offered.find(({ group }) => group === "goals")
        ?.tools,
    ).toEqual(["goal_list"]);
    expect(offered({ ...worker, project: false })).not.toContain("goals");
    const lead = { ...manager, canCreateChild: false, relists: true };
    expect(
      showSessionTools(lead).offered.find(({ group }) => group === "goals")
        ?.tools,
    ).toContain("goal_list");
    expect(offered({ ...lead, project: false })).not.toContain("goals");
  });

  it("shows a worker the turns of a child a person spawned under it, and nothing that steers one", () => {
    expect(offered(worker)).not.toContain("children");
    const parent = { ...worker, children: 1, liveChildren: 1 };
    expect(shown(parent)).toEqual([...DEFAULT, "turn_show"]);
    expect(showSessionTools({ ...worker, relists: false }).tools).toContain(
      "turn_show",
    );
  });

  it("offers no Project tools to a Session that belongs to no Project", () => {
    const facts = { ...worker, project: false };
    expect(shown(facts)).toEqual(DEFAULT);
    expect(offered(facts)).toEqual([
      "board",
      "browser",
      "fork",
      "mailbox",
      "pulls",
      "runtime",
      "triggers",
    ]);
    expect(
      showSessionTools(facts, ["pages", "project", "routines"]).unavailable,
    ).toEqual(["pages", "project", "routines"]);
  });

  it("shows a Project's main Session its Project and how to create a child", () => {
    expect(shown(manager)).toEqual(
      sorted([...DEFAULT, ...PROJECT, "project_guard_show", ...SPAWN]),
    );
    expect(offered(manager)).toEqual([
      "board",
      "browser",
      "fork",
      "goals",
      "mailbox",
      "pages",
      "pulls",
      "routines",
      "runtime",
      "triggers",
    ]);
  });

  it("shows the tools that drive a child while one lives and offers its goals and its queue", () => {
    const facts = { ...manager, children: 1, liveChildren: 1 };
    expect(shown(facts)).toEqual(
      sorted([
        ...DEFAULT,
        ...PROJECT,
        "project_guard_show",
        ...SPAWN,
        ...CHILDREN,
      ]),
    );
    expect(offered(facts)).toEqual(expect.arrayContaining(["goals", "queue"]));
    expect(offered(facts)).not.toContain("children");
    expect(
      showSessionTools(facts, ["queue"]).tools.filter((name) =>
        name.startsWith("turn_"),
      ),
    ).toEqual(
      expect.arrayContaining([
        "turn_cancel",
        "turn_queue_edit",
        "turn_queue_list",
        "turn_queue_promote",
      ]),
    );
    expect(showSessionTools(facts, ["queue"]).tools).toEqual(
      expect.arrayContaining([
        "session_background_cancel_confirm",
        "session_background_cancel_preview",
      ]),
    );
  });

  it("drops the child tools once every child ended and keeps them offered", () => {
    const facts = { ...manager, children: 2 };
    expect(shown(facts)).toEqual(shown(manager));
    expect(offered(facts)).toEqual([
      "board",
      "browser",
      "children",
      "fork",
      "goals",
      "mailbox",
      "pages",
      "pulls",
      "queue",
      "routines",
      "runtime",
      "triggers",
    ]);
  });

  it("never shows or offers child creation to an orchestrator at the depth limit", () => {
    const facts = { ...manager, canCreateChild: false, manager: false };
    expect(shown(facts)).toEqual(DEFAULT);
    expect(offered(facts)).toEqual([
      "board",
      "browser",
      "fork",
      "goals",
      "mailbox",
      "pages",
      "project",
      "pulls",
      "routines",
      "runtime",
      "triggers",
    ]);
    const asked = showSessionTools(facts, ["spawn", "children"]);
    expect(asked.unavailable).toEqual(["children", "spawn"]);
    expect(sorted(asked.tools)).toEqual(DEFAULT);
  });

  it("shows an orchestrator with no Project how to create a child and no Project tools", () => {
    const facts = { ...manager, project: false };
    expect(shown(facts)).toEqual(sorted([...DEFAULT, ...SPAWN]));
    expect(offered(facts)).not.toContain("project");
    expect(offered(facts)).not.toContain("pages");
  });
});

describe("loading a group", () => {
  it("adds the group's tools and stops offering it", () => {
    const loaded = showSessionTools(worker, ["board", "secrets"]);
    expect(loaded.loaded).toEqual(["board", "inbox", "secrets"]);
    expect(loaded.offered.map(({ group }) => group)).toEqual([
      "browser",
      "fork",
      "goals",
      "mailbox",
      "pages",
      "project",
      "pulls",
      "routines",
      "runtime",
      "triggers",
    ]);
    expect(loaded.tools).toHaveLength(DEFAULT.length + 12);
    expect(loaded.tools).toEqual(
      expect.arrayContaining([
        "board_task_claim",
        "secret_http",
        "secret_reference",
        "secret_request",
        ...CORE,
      ]),
    );
  });

  it("names each offered group's tools and summary", () => {
    const { offered: groups } = showSessionTools(worker);
    expect(groups.find(({ group }) => group === "mailbox")).toEqual({
      group: "mailbox",
      summary: "Messages to and from the Sessions of your Workspace.",
      tools: [
        "session_inbox_ack",
        "session_inbox_check",
        "session_message_send",
      ],
    });
    expect(groups.find(({ group }) => group === "project")?.tools).toEqual(
      PROJECT,
    );
    expect(groups.find(({ group }) => group === "pages")?.tools).toEqual(
      PAGES.filter((name) => !/_(archive|create|move)$/u.test(name)),
    );
    expect(
      sorted(
        showSessionTools(manager).offered.find(({ group }) => group === "pages")
          ?.tools ?? [],
      ),
    ).toEqual(PAGES);
    expect(groups.find(({ group }) => group === "pulls")?.tools).toEqual([
      "pr_checks_log_read",
      "pr_checks_rerun_preview",
      "pr_link",
      "pr_merge_preview",
      "pr_status",
      "pr_unlink",
      "session_git_ship_preview",
    ]);
    expect(groups.find(({ group }) => group === "triggers")?.tools).toEqual([
      "trigger_cancel",
      "trigger_create",
      "trigger_list",
      "trigger_show",
    ]);
  });

  it("answers within the result schema for every role and standing", () => {
    [worker, manager, { ...manager, children: 3, liveChildren: 1 }].forEach(
      (facts) => {
        [undefined, ["board"] as const, ["spawn", "goals"] as const].forEach(
          (load) => {
            expect(
              sessionToolsShowResultSchema.safeParse(
                showSessionTools(facts, load),
              ).success,
            ).toBe(true);
          },
        );
      },
    );
  });
});

describe("an executor that lists tools once", () => {
  it("gets every tool of its role from the start, since it could load none later", () => {
    (["worker", "orchestrator"] as const).forEach((role) => {
      const facts = {
        ...(role === "worker" ? worker : manager),
        relists: false,
      };
      const answer = showSessionTools(facts);
      expect(sorted(answer.tools)).toEqual(
        sorted(workerToolDefinitions(role).map(({ name }) => name)),
      );
      expect(answer.offered).toEqual([]);
    });
  });

  it("still withholds what the Session can never use", () => {
    const leaf = showSessionTools({
      ...manager,
      canCreateChild: false,
      manager: false,
      relists: false,
    });
    expect(leaf.tools).not.toContain("session_create");
    expect(leaf.tools).not.toContain("turn_send");
    expect(leaf.tools).toContain("goal_list");
    expect(leaf.tools).toContain("project_guard_show");
    expect(
      showSessionTools({ ...worker, project: false, relists: false }).tools,
    ).not.toContain("session_list");
  });
});

describe("showing is not granting", () => {
  it("names no tool outside the Session's role, whatever it loads", () => {
    const names = new Set(workerToolDefinitions().map(({ name }) => name));
    expect(names.size).toBe(SESSION_ROLE_OPERATIONS.worker.length);
    const everything = showSessionTools({ ...worker, relists: false }, [
      "spawn",
      "children",
      "goals",
    ]);
    expect(everything.tools.filter((name) => !names.has(name))).toEqual([]);
  });

  it("puts every tool of a role in exactly one group, so each can be loaded", () => {
    (["worker", "orchestrator"] as const).forEach((role) => {
      const reachable = showSessionTools({
        ...manager,
        children: 1,
        liveChildren: 1,
        relists: false,
        role,
      });
      expect(sorted(reachable.tools)).toEqual(
        sorted(workerToolDefinitions(role).map(({ name }) => name)),
      );
    });
  });
});

describe("a Session started with a selection of groups", () => {
  it("starts a relisting executor with the chosen groups and core, and keeps the rest to load", () => {
    const facts = { ...manager, chosen: ["board", "project"] as const };
    const answer = showSessionTools(facts);
    expect(answer.loaded).toEqual(["board", "core", "project"]);
    expect(answer.tools).toContain("context_show");
    expect(answer.tools).toContain("session_search");
    expect(answer.tools).not.toContain("session_create");
    expect(offered(facts)).toContain("spawn");
    expect(offered(facts)).toContain("browser");
    const later = showSessionTools(facts, ["spawn"]);
    expect(later.loaded).toContain("spawn");
    expect(later.tools).toContain("session_create");
  });

  it("holds a non-relisting executor to exactly the chosen groups and core", () => {
    const facts = {
      ...manager,
      chosen: ["board"] as const,
      relists: false,
    };
    const answer = showSessionTools(facts, ["spawn"]);
    expect(answer.loaded).toEqual(["board", "core"]);
    expect(answer.offered).toEqual([]);
    expect(answer.tools).not.toContain("session_create");
    expect(answer.unavailable).toEqual(["spawn"]);
  });

  it("never adds a group the facts withhold, and never drops core", () => {
    const facts = {
      ...worker,
      chosen: ["spawn", "children"] as const,
      project: false,
    };
    const answer = showSessionTools(facts);
    expect(answer.loaded).toEqual(["core"]);
    expect(sorted(answer.tools)).toEqual(CORE);
    expect(
      showSessionTools({ ...facts, chosen: [], relists: false }).tools,
    ).toEqual(showSessionTools({ ...worker, chosen: [] }).tools);
  });
});
