import { EXECUTOR_IDS } from "@maiaos/protocol/executor";

import type {
  AgentRow,
  AnswerOption,
  ConversationMessage,
  ExecutorKind,
  Machine,
  Picker,
  PickerOptions,
  PreviewData,
  SessionRow,
  SessionStatus,
} from "../..";
import type { PanelTools } from "../../dock";

/*
 * Mock data for the preview: four Projects building a small product, the
 * manager conversation of the first, and three usage meters. The names and
 * tasks are fiction; none names a real product, vendor or model.
 */

const READY = "Ready for your next message";

/** The line under a plain row's title for each status. */
const statusLineOf = (status: SessionStatus) => {
  switch (status) {
    case "done":
      return "";
    case "failed":
      return "Stopped on an error";
    case "needs-you":
      return "Asked you a question";
    case "running":
      return "Working";
    case "idle":
    case "unread":
      return READY;
  }
};

/** The Agents that start Sessions, for the Sessions panel's "by Agent" grouping. */
const STARTED_BY = {
  budget: { id: "agent-budget", name: "Budget reviewer" },
  release: { id: "agent-release", name: "Release manager" },
  storeText: { id: "agent-store-text", name: "Store text writer" },
  triage: { id: "agent-triage", name: "Feedback triage" },
} as const;

/**
 * The machines of the sample Workspace: neutral names, one offline, and one
 * that lacks an executor so the picker can show a disabled choice.
 */
export const MACHINES: readonly Machine[] = [
  {
    executors: [
      EXECUTOR_IDS.claudeCode,
      EXECUTOR_IDS.codex,
      EXECUTOR_IDS.maiaAgent,
    ],
    id: "studio-mac",
    load: 0.42,
    name: "studio-mac",
    online: true,
  },
  {
    executors: [EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.maiaAgent],
    id: "build-linux-1",
    load: 0.78,
    name: "build-linux-1",
    online: true,
  },
  {
    executors: [EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.codex],
    id: "cloud-sandbox",
    load: 0.15,
    name: "cloud-sandbox",
    online: true,
  },
  {
    executors: [EXECUTOR_IDS.claudeCode],
    id: "lab-mini",
    load: 0,
    name: "lab-mini",
    online: false,
  },
];

const machineIn = (id: string): Machine => {
  const found = MACHINES.find((machine) => machine.id === id);
  if (found === undefined) throw new Error(`No sample machine ${id}.`);
  return found;
};

/** The protocol executor id and the machine a sample row of each neutral kind runs on. */
const RUNS_ON: Readonly<
  Record<
    ExecutorKind,
    { readonly executorId: string; readonly machine: Machine }
  >
> = {
  alpha: {
    executorId: EXECUTOR_IDS.claudeCode,
    machine: machineIn("studio-mac"),
  },
  beta: { executorId: EXECUTOR_IDS.codex, machine: machineIn("cloud-sandbox") },
  gamma: {
    executorId: EXECUTOR_IDS.maiaAgent,
    machine: machineIn("build-linux-1"),
  },
};

/** A plain row: id, title, status, short age and, when not `alpha`, the executor. */
const row = ([id, title, status, age, executor = "alpha"]: readonly [
  string,
  string,
  SessionStatus,
  string,
  ExecutorKind?,
]): SessionRow => ({
  age,
  executor,
  ...RUNS_ON[executor],
  id,
  result: status === "done" ? "Merged and released." : "",
  status,
  statusLine: statusLineOf(status),
  title,
  when: `${age} ago`,
});

/** The answers a question offers, and the id of the one it suggests. */
type Offer = {
  readonly options: readonly AnswerOption[];
  readonly recommended: string;
};

/** A needs-you row that carries its question, which the Sessions panel shows with an Answer action. */
const asking = (
  session: SessionRow,
  question: string,
  offer?: Offer,
): SessionRow => ({
  ...session,
  question,
  ...offer,
});

const SYNC_QUESTION =
  "Retry for up to 2 minutes, or keep trying until the network returns?";
const SYNC_OFFER: Offer = {
  options: [
    {
      hint: "Stops with an error if the network is still down.",
      id: "two-minutes",
      label: "Retry for up to 2 minutes",
    },
    {
      hint: "Can run for a long time on a bad connection.",
      id: "until-back",
      label: "Keep trying until the network returns",
    },
  ],
  recommended: "two-minutes",
};

/** A row an Agent started. */
const startedBy = (
  session: SessionRow,
  agent: NonNullable<SessionRow["agent"]>,
): SessionRow => ({ ...session, agent });

const PANTRY: readonly SessionRow[] = [
  {
    age: "19m",
    executor: "beta",
    id: "pantry-barcode",
    result: "",
    status: "idle",
    statusLine: READY,
    title: "Add a barcode fallback when the lookup misses",
    when: "19m ago",
  },
  asking(
    {
      age: "56m",
      executor: "alpha",
      id: "pantry-sync",
      result: "",
      status: "needs-you",
      statusLine: "Asked you a question",
      title: "Fix the sync retry on slow networks",
      when: "56m ago",
    },
    SYNC_QUESTION,
    SYNC_OFFER,
  ),
  {
    age: "1h",
    agent: STARTED_BY.storeText,
    executor: "alpha",
    id: "pantry-store-text",
    result: "",
    status: "running",
    statusLine: "Paused for usage limits",
    title: "Write the store text for the tablet release",
    when: "1h ago",
  },
  {
    age: "3h",
    agent: STARTED_BY.triage,
    executor: "gamma",
    id: "pantry-units-reply",
    result: "",
    status: "unread",
    statusLine: READY,
    title: "Draft a reply about switching units",
    when: "3h ago",
  },
  {
    age: "12h",
    agent: STARTED_BY.release,
    executor: "alpha",
    id: "pantry-build",
    result:
      "Pull request #212 open: version 1.8 (80) with the changelog for 9 merged changes (saved lists, meal notes, faster search).",
    status: "done",
    statusLine: "",
    title: "Prepare the 1.8 build",
    when: "12h ago",
  },
  {
    age: "3d",
    executor: "alpha",
    id: "pantry-cache-review",
    result:
      "Approved with one note. The fix writes the corrected totals before the next read, which keeps the list stable offline.",
    status: "done",
    statusLine: "",
    title: "Review the offline cache fix",
    when: "11/22/2026",
  },
  {
    age: "4d",
    executor: "alpha",
    id: "pantry-camera-tap",
    result:
      "Fixed: the capture button now uses its whole circle as the tap area on small screens.",
    status: "done",
    statusLine: "",
    title: "Fix the camera button tap area on small phones",
    when: "11/21/2026",
  },
];

/**
 * What the picker offers: the executors by their protocol ids with the effort
 * levels the protocol defines for each. The models are neutral names; the
 * Node reports none yet.
 */
const PICKER_OPTIONS: PickerOptions = {
  executors: [
    {
      efforts: ["low", "medium", "high", "xhigh", "max"],
      glyph: "alpha",
      id: EXECUTOR_IDS.claudeCode,
      label: "Claude Code",
      models: ["Model L", "Model M", "Model S"],
    },
    {
      efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
      glyph: "beta",
      id: EXECUTOR_IDS.codex,
      label: "Codex CLI",
      models: ["Model R", "Model Q"],
    },
    {
      efforts: [],
      glyph: "gamma",
      id: EXECUTOR_IDS.maiaAgent,
      label: "Maia Agent",
      models: [],
    },
  ],
  machines: MACHINES,
};

/** A Session's picker; `changeable` marks what a started Session lets the person switch. */
const picked = (
  executor: string,
  levels: { readonly effort: string; readonly model: string },
  changeable?: Picker["changeable"],
): Picker => ({
  ...(changeable === undefined ? {} : { changeable }),
  ...levels,
  executor,
});

/** A record keyed by ids: entries let the keys keep their hyphens. */
const recordOf = <TValue>(
  entries: readonly (readonly [string, TValue])[],
): Readonly<Record<string, TValue>> => Object.fromEntries(entries);

const said = (id: string, text: string): ConversationMessage => ({
  id,
  kind: "assistant",
  text,
});

const asked = (id: string, text: string): ConversationMessage => ({
  id,
  kind: "person",
  text,
});

/** Sessions in no Project: scratch work started from the Workspace. */
const LABS_LOOSE: readonly SessionRow[] = [
  asking(
    row([
      "labs-vendor-quotes",
      "Compare the two hosting quotes",
      "needs-you",
      "12m",
    ]),
    "Keep the yearly plan, or switch to monthly billing?",
  ),
  row([
    "labs-offsite",
    "Plan the January team offsite",
    "running",
    "30m",
    "beta",
  ]),
  row(["labs-hiring-post", "Draft the job post for a designer", "done", "1d"]),
];

/** The messages of the Sessions in no Project, by Session id. */
const LOOSE_TALK: readonly (readonly [
  string,
  readonly ConversationMessage[],
])[] = [
  [
    "labs-vendor-quotes",
    [
      asked("lq1", "compare the two hosting quotes in my inbox"),
      said(
        "lq2",
        "The first quote is 18% cheaper on the yearly plan; the second bills monthly with no commitment. Keep the yearly plan, or switch to monthly billing?",
      ),
    ],
  ],
  [
    "labs-offsite",
    [
      asked("lo1", "find three venues near the coast for 12 people"),
      said("lo2", "Looking at venues with rooms for 12 and a meeting space."),
    ],
  ],
  [
    "p-taxes",
    [
      asked("pt1", "list what I still need for the tax return"),
      said(
        "pt2",
        "You still need the bank interest statement and the receipt for the new laptop.",
      ),
    ],
  ],
];

/** What each Project's manager is doing, for its default Agent row. */
const MANAGER_STATES: Readonly<Record<string, AgentRow["state"]>> = {
  harbor: "needs-you",
  pantry: "working",
};

/**
 * The one name of a default Agent, the Workspace's and each Project's: the
 * Manager, flagged as default and never deleted.
 */
export const DEFAULT_AGENT_NAME = "Manager";

/** The Session on its executor's sample machine, unless it names one itself. */
const placed = (session: SessionRow): SessionRow => ({
  ...RUNS_ON[session.executor],
  ...session,
});

/**
 * Every Session runs on a machine (owner decision 30), so every sample
 * Session names one: its executor's, unless the row names its own.
 */
const onMachines = (data: PreviewData): PreviewData => ({
  ...data,
  ...(data.agentSessions === undefined
    ? {}
    : {
        agentSessions: Object.fromEntries(
          Object.entries(data.agentSessions).map(([id, sessions]) => [
            id,
            sessions.map(placed),
          ]),
        ),
      }),
  ...(data.looseSessions === undefined
    ? {}
    : { looseSessions: data.looseSessions.map(placed) }),
  projects: data.projects.map((project) => ({
    ...project,
    sessions: project.sessions.map(placed),
  })),
});

/**
 * Each Project's rail Agents: its manager first (the default Agent, whose
 * home Session is the Project chat), then the Workspace's Agents scoped to
 * it. Prototype data: the adapter reads them from `agent.list` later.
 */
const withProjectAgents = (data: PreviewData): PreviewData => ({
  ...data,
  projects: data.projects.map((project) => ({
    ...project,
    agents: [
      {
        about: `I run ${project.name}: I start its Sessions and keep its goals.`,
        avatar: { initial: "M", tone: project.avatar.tone },
        homeSessionId: project.id,
        id: `manager-${project.id}`,
        isDefault: true,
        name: DEFAULT_AGENT_NAME,
        scope: { kind: "project", projectId: project.id },
        state: MANAGER_STATES[project.id] ?? "idle",
      },
      ...(data.agents ?? []).filter(({ scope }) =>
        scope.kind === "project"
          ? scope.projectId === project.id
          : scope.projectIds.includes(project.id),
      ),
    ],
  })),
});

/** A sample Workspace as the shell reads it: every Session placed, every Project's Agents listed. */
const sampleOf = (data: PreviewData): PreviewData =>
  withProjectAgents(onMachines(data));

/** The right panel's tool panes: one Session of the Pantry Project, mid-review. No Node read serves them yet. */
const PANEL_TOOLS: PanelTools = {
  browser: { url: "http://127.0.0.1:5173/recipes" },
  changes: [
    {
      deletions: 3,
      hunks: [
        {
          header: "@@ -12,9 +12,13 @@ export const scaleRecipe = (",
          lines: [
            "   recipe: Recipe,",
            "   servings: number,",
            " ): Recipe => {",
            "-  const factor = servings / recipe.servings;",
            "-  return { ...recipe, servings };",
            "+  if (servings <= 0) return recipe;",
            "+  const factor = servings / recipe.servings;",
            "+  const items = recipe.items.map((item) => ({",
            "+    ...item,",
            "+    amount: roundAmount(item.amount * factor),",
            "+  }));",
            "+  return { ...recipe, items, servings };",
            " };",
            "-",
          ],
        },
      ],
      insertions: 7,
      path: "src/recipes/scale.ts",
      status: "modified",
    },
    {
      deletions: 0,
      hunks: [
        {
          header: "@@ -0,0 +1,8 @@",
          lines: [
            '+import { describe, expect, it } from "vitest";',
            "+",
            '+import { scaleRecipe } from "./scale";',
            "+",
            '+describe("scaleRecipe", () => {',
            '+  it("keeps a recipe for zero servings", () => {});',
            '+  it("rounds scaled amounts", () => {});',
            "+});",
          ],
        },
      ],
      insertions: 8,
      path: "src/recipes/scale.test.ts",
      status: "added",
    },
    {
      deletions: 1,
      hunks: [
        {
          header: "@@ -1,4 +1,4 @@",
          lines: [
            "-export const roundAmount = (n: number) => Math.round(n);",
            "+export const roundAmount = (n: number) => Math.round(n * 4) / 4;",
            " ",
            ' export const UNITS = ["g", "ml", "pc"] as const;',
          ],
        },
      ],
      insertions: 1,
      path: "src/recipes/round.ts",
      status: "modified",
    },
  ],
  files: {
    branch: "fix/scale-zero-servings",
    contents: [
      {
        lines: ["{", '  "name": "pantry",', '  "private": true', "}"],
        path: "package.json",
      },
      {
        lines: ["# Pantry", "", "Plan meals from what is in the cupboard."],
        path: "README.md",
      },
      {
        lines: [
          "export const roundAmount = (n: number) => Math.round(n * 4) / 4;",
          "",
          'export const UNITS = ["g", "ml", "pc"] as const;',
        ],
        path: "src/recipes/round.ts",
      },
      {
        lines: [
          'import type { Recipe } from "./recipe";',
          'import { roundAmount } from "./round";',
          "",
          "export const scaleRecipe = (",
          "  recipe: Recipe,",
          "  servings: number,",
          "): Recipe => {",
          "  if (servings <= 0) return recipe;",
          "  const factor = servings / recipe.servings;",
          "  const items = recipe.items.map((item) => ({",
          "    ...item,",
          "    amount: roundAmount(item.amount * factor),",
          "  }));",
          "  return { ...recipe, items, servings };",
          "};",
        ],
        path: "src/recipes/scale.ts",
      },
    ],
    tree: [
      {
        children: [
          {
            children: [
              { name: "recipe.ts", path: "src/recipes/recipe.ts" },
              {
                change: "modified",
                name: "round.ts",
                path: "src/recipes/round.ts",
              },
              {
                change: "modified",
                name: "scale.ts",
                path: "src/recipes/scale.ts",
              },
              {
                change: "added",
                name: "scale.test.ts",
                path: "src/recipes/scale.test.ts",
              },
            ],
            name: "recipes",
            path: "src/recipes",
          },
          { name: "main.ts", path: "src/main.ts" },
        ],
        name: "src",
        path: "src",
      },
      { name: "package.json", path: "package.json" },
      { name: "README.md", path: "README.md" },
    ],
  },
  logs: [
    {
      at: "22:01:04",
      id: "l1",
      level: "info",
      source: "session",
      text: "Turn started",
    },
    {
      at: "22:01:06",
      id: "l2",
      level: "debug",
      source: "worktree",
      text: "Checked out fix/scale-zero-servings",
    },
    {
      at: "22:01:19",
      id: "l3",
      level: "info",
      source: "terminal",
      text: "Ran pnpm test (exit 1)",
    },
    {
      at: "22:01:20",
      id: "l4",
      level: "warn",
      source: "session",
      text: "1 test failed: rounds scaled amounts",
    },
    {
      at: "22:02:41",
      id: "l5",
      level: "info",
      source: "terminal",
      text: "Ran pnpm test (exit 0)",
    },
    {
      at: "22:02:55",
      id: "l6",
      level: "error",
      source: "review",
      text: "Check lint failed on the pull request",
    },
    {
      at: "22:03:02",
      id: "l7",
      level: "info",
      source: "session",
      text: "Waiting for your answer",
    },
  ],
  logsStreaming: true,
  pullRequest: {
    base: "main",
    branch: "fix/scale-zero-servings",
    checks: [
      { duration: "1m 12s", id: "c1", name: "typecheck", status: "passed" },
      { duration: "2m 40s", id: "c2", name: "unit tests", status: "passed" },
      { duration: "38s", id: "c3", name: "lint", status: "failed" },
      { id: "c4", name: "e2e", status: "pending" },
      { id: "c5", name: "deploy preview", status: "skipped" },
    ],
    headSha: "4f1c9e07b2d84a6e9c3f5a1b7d2e8c6f0a9b3d51",
    mergeable: "mergeable",
    number: 128,
    repository: "example/pantry",
    reviews: [
      { author: "rmoreau", id: "r1", state: "approved" },
      { author: "jlin", id: "r2", state: "changes-requested" },
      { author: "review-agent", id: "r3", state: "waiting" },
    ],
    state: "open",
    title: "Keep a recipe unchanged for zero servings",
    url: "https://code.example/example/pantry/pull/128",
  },
  runs: [
    {
      age: "3m",
      branch: "fix/scale-zero-servings",
      id: "run-3",
      jobs: [
        { duration: "1m 12s", id: "j1", name: "typecheck", status: "passed" },
        { duration: "2m 40s", id: "j2", name: "unit tests", status: "passed" },
        { duration: "38s", id: "j3", name: "lint", status: "failed" },
        { id: "j4", name: "e2e", status: "running" },
      ],
      name: "CI",
      status: "failed",
    },
    {
      age: "41m",
      branch: "fix/scale-zero-servings",
      id: "run-2",
      jobs: [
        { duration: "1m 08s", id: "j5", name: "typecheck", status: "passed" },
        { duration: "2m 51s", id: "j6", name: "unit tests", status: "passed" },
      ],
      name: "CI",
      status: "passed",
    },
    {
      age: "2h",
      branch: "main",
      id: "run-1",
      jobs: [
        { duration: "4m 02s", id: "j7", name: "nightly", status: "passed" },
      ],
      name: "Nightly",
      status: "passed",
    },
  ],
  terminal: {
    cwd: "~/pantry",
    lines: [
      { id: "t1", kind: "command", text: "pnpm test src/recipes" },
      { id: "t2", kind: "output", text: " RUN  src/recipes" },
      {
        id: "t3",
        kind: "output",
        text: " ✓ scale.test.ts > keeps a recipe for zero servings",
      },
      {
        id: "t4",
        kind: "error",
        text: " × scale.test.ts > rounds scaled amounts",
      },
      { id: "t5", kind: "output", text: "   expected 1.25 to be 1.3" },
      { id: "t6", kind: "output", text: " Tests  1 failed | 1 passed (2)" },
      { id: "t7", kind: "command", text: "git status --short" },
      { id: "t8", kind: "output", text: " M src/recipes/round.ts" },
      { id: "t9", kind: "output", text: " M src/recipes/scale.ts" },
      { id: "t10", kind: "output", text: "?? src/recipes/scale.test.ts" },
    ],
  },
};

export const PREVIEW_DATA: PreviewData = sampleOf({
  agents: [
    {
      about: "I watch the nightly builds and prepare each release.",
      avatar: { initial: "R", tone: 3 },
      homeSessionId: "agent-release-home",
      id: "agent-release",
      name: "Release manager",
      scope: {
        kind: "workspace",
        projectIds: ["pantry", "harbor", "sample-app"],
      },
      state: "working",
      suggestions: [
        "Check the nightly build",
        "Draft notes for the next release",
        "What blocks the tablet release?",
      ],
    },
    {
      about: "I read new feedback and group it by what people ask for.",
      avatar: { initial: "F", tone: 1 },
      homeSessionId: "agent-triage-home",
      id: "agent-triage",
      name: "Feedback triage",
      scope: { kind: "workspace", projectIds: ["pantry", "ledger"] },
      state: "needs-you",
      suggestions: ["Triage the new feedback", "Which feedback repeats most?"],
    },
    {
      about: "I write the store text and check each translation.",
      avatar: { initial: "S", tone: 4 },
      homeSessionId: "agent-store-text-home",
      id: "agent-store-text",
      name: "Store text writer",
      scope: { kind: "project", projectId: "pantry" },
      state: "idle",
      suggestions: [
        "Write the tablet release text",
        "Check the store text for typos",
      ],
    },
    {
      about: "I review spending and flag costs that jump.",
      avatar: { initial: "B", tone: 2 },
      id: "agent-budget",
      name: "Budget reviewer",
      scope: { kind: "project", projectId: "harbor" },
      state: "idle",
      suggestions: [
        "Review the budget view",
        "Summarise this month's spend",
        "Flag costs that doubled",
      ],
    },
  ],
  assistant: {
    about: "I keep track of what needs you and start the right Session.",
    avatar: { initial: "M", tone: 1 },
    homeSessionId: "assistant-home",
    id: "agent-assistant",
    isDefault: true,
    name: DEFAULT_AGENT_NAME,
    scope: {
      kind: "workspace",
      projectIds: ["pantry", "harbor", "ledger", "sample-app"],
    },
    state: "idle",
    suggestions: [
      "What needs me today?",
      "Start a Session in Pantry",
      "Summarise yesterday's work",
    ],
  },
  conversations: recordOf([
    ...LOOSE_TALK,
    [
      "pantry",
      [
        {
          id: "m1",
          kind: "person",
          text: "someone asked if they can switch between grams and ounces. check the setting and draft a reply in my voice, dont send",
        },
        {
          agentId: "manager-pantry",
          id: "m2",
          kind: "assistant",
          text: "I'll start a Session to check the setting and draft a reply. Nothing gets sent.",
        },
        {
          id: "m3",
          kind: "child-session",
          session: {
            executor: "gamma",
            executorId: EXECUTOR_IDS.maiaAgent,
            id: "pantry-units-reply",
            title: "Draft a reply about switching units",
          },
        },
        {
          authorId: "person-sam",
          id: "m3a",
          kind: "person",
          text: "Can you ask @Lea Martin for the tablet screenshots? #Write the store text for the tablet release needs them.",
        },
        {
          id: "m4",
          kind: "person",
          text: "write the store text for the tablet release in all our languages",
        },
        {
          agentId: "manager-pantry",
          id: "m5",
          kind: "assistant",
          text: "I'll start a Session for the store text in every language.",
        },
        {
          id: "m6",
          kind: "child-session",
          session: {
            executor: "alpha",
            executorId: EXECUTOR_IDS.claudeCode,
            id: "pantry-store-text",
            title: "Write the store text for the tablet release",
          },
        },
        {
          authorId: "person-noor",
          id: "m6a",
          kind: "person",
          text: "The budget check moved to ~Payroll: see #Run the November payroll check.",
        },
        {
          id: "m7",
          kind: "person",
          text: "a user says their list stops syncing on the train. look into it",
        },
        {
          agentId: "manager-pantry",
          id: "m8",
          kind: "assistant",
          text: "I'll start a Session to trace how the sync retries on a slow network.",
        },
        {
          id: "m9",
          kind: "child-session",
          session: {
            executor: "alpha",
            executorId: EXECUTOR_IDS.claudeCode,
            id: "pantry-sync",
            title: "Fix the sync retry on slow networks",
          },
        },
        {
          id: "m10",
          kind: "person",
          text: "someone wrote that barcodes for store brands never work. add a fallback when the lookup misses",
        },
        {
          agentId: "manager-pantry",
          id: "m11",
          kind: "assistant",
          text: "I'll start a Session for the lookup change and the barcode test suite.",
        },
        {
          id: "m12",
          kind: "child-session",
          session: {
            executor: "beta",
            executorId: EXECUTOR_IDS.codex,
            id: "pantry-barcode",
            title: "Add a barcode fallback when the lookup misses",
          },
        },
      ],
    ],
    [
      "agent-release-home",
      [
        asked("ar1", "Is tonight's build on track?"),
        said(
          "ar2",
          "Yes. The last 5 nightly builds passed, and the 1.8 pull request is the only open change. I will run the check again at 02:00.",
        ),
      ],
    ],
    [
      "agent-store-text-home",
      [
        asked("as1", "Keep the tablet text under 4000 characters."),
        said(
          "as2",
          "Done. The English text is 3,820 characters. I will check each translation against the limit.",
        ),
      ],
    ],
    [
      "agent-triage-home",
      [
        asked("at1", "What did people write about this week?"),
        said(
          "at2",
          "34 new messages. The two largest groups are syncing on slow networks (11) and barcodes for store brands (7). Both already have a Session, so I started none.",
        ),
      ],
    ],
    [
      "harbor",
      [
        asked(
          "h1",
          "the feedback form says invalid token again. can you fix it",
        ),
        said(
          "h2",
          "I'll start a Session to trace the token on the feedback form.",
        ),
        {
          id: "h3",
          kind: "child-session",
          session: {
            executor: "alpha",
            executorId: EXECUTOR_IDS.claudeCode,
            id: "harbor-token",
            title: "Fix the invalid token on feedback",
          },
        },
      ],
    ],
    [
      "harbor-token",
      [
        asked("ht1", "Fix the invalid token on feedback."),
        said(
          "ht2",
          "The feedback form sends an expired token after the app returns from the background. I am refreshing the token before each send.",
        ),
      ],
    ],
    [
      "pantry-barcode",
      [
        asked(
          "pb1",
          "Someone wrote that barcodes for store brands never work. Add a fallback when the lookup misses.",
        ),
        said(
          "pb2",
          "When the lookup finds nothing, the app now asks for the product name and saves the barcode with it, so the next scan works. The barcode test suite passes: 48 tests.",
        ),
      ],
    ],
    [
      "pantry-build",
      [
        asked("pu1", "Prepare the 1.8 build."),
        said(
          "pu2",
          "Pull request #212 is open: version 1.8 (80) with the changelog for 9 merged changes (saved lists, meal notes, faster search).",
        ),
      ],
    ],
    [
      "pantry-store-text",
      [
        asked(
          "ps1",
          "Write the store text for the tablet release in all our languages.",
        ),
        said(
          "ps2",
          "I wrote the English text and 6 of 9 translations: French, German, Spanish, Italian, Portuguese and Dutch.",
        ),
        said(
          "ps3",
          "The last three languages are next. I stopped here because the usage limit was reached.",
        ),
      ],
    ],
    [
      "pantry-sync",
      [
        asked(
          "py1",
          "A user says their list stops syncing on the train. Look into it.",
        ),
        said(
          "py2",
          "The retry gives up after 3 attempts, 2 seconds apart. On a slow network a request often needs longer, so the list does not sync again until the app restarts.",
        ),
        said(
          "py3",
          "I can fix it with a wait that grows between attempts. I need one limit from you before I change it.",
        ),
      ],
    ],
    [
      "pantry-units-reply",
      [
        asked(
          "pr1",
          "Check whether people can switch between grams and ounces, then draft a reply in my voice. Do not send it.",
        ),
        said(
          "pr2",
          "The setting is in Preferences, under Units. People can switch between grams and ounces at any time, and saved lists convert the next time they open.",
        ),
        said(
          "pr3",
          'Draft reply: "Yes, you can. Open Preferences, choose Units and pick ounces. Your saved lists convert the next time you open them." I did not send it.',
        ),
      ],
    ],
    [
      "sample-app",
      [
        asked("t1", "the current time line jumps back after midnight"),
        said("t2", "I'll start a Session for the time line."),
        {
          id: "t3",
          kind: "child-session",
          session: {
            executor: "gamma",
            executorId: EXECUTOR_IDS.maiaAgent,
            id: "sample-app-time-line",
            title: "Fix the current time line after midnight",
          },
        },
      ],
    ],
    [
      "sample-app-time-line",
      [
        asked("tt1", "Fix the current time line after midnight."),
        said(
          "tt2",
          "The line reads the date once at launch, so it stays on yesterday after midnight. I am moving the read to each minute tick.",
        ),
      ],
    ],
  ]),
  inboxUnread: 4,
  looseSessions: LABS_LOOSE,
  panelTools: PANEL_TOOLS,
  picker: {
    effort: "medium",
    executor: EXECUTOR_IDS.claudeCode,
    model: "Model L",
  },
  pickerOptions: PICKER_OPTIONS,
  pickers: recordOf([
    ["agent-budget", picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" })],
    [
      "agent-release-home",
      picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
    ],
    [
      "agent-store-text-home",
      picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
    ],
    [
      "agent-triage-home",
      picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
    ],
    [
      "assistant-home",
      picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
    ],
    [
      "harbor",
      picked(
        EXECUTOR_IDS.claudeCode,
        { effort: "medium", model: "Model L" },
        {
          effort: true,
        },
      ),
    ],
    [
      "harbor-token",
      picked(EXECUTOR_IDS.claudeCode, { effort: "low", model: "Model S" }),
    ],
    [
      "pantry",
      picked(
        EXECUTOR_IDS.claudeCode,
        { effort: "medium", model: "Model L" },
        {
          effort: true,
        },
      ),
    ],
    [
      "pantry-barcode",
      picked(
        EXECUTOR_IDS.codex,
        { effort: "high", model: "Model R" },
        {
          effort: true,
        },
      ),
    ],
    [
      "pantry-build",
      picked(EXECUTOR_IDS.claudeCode, { effort: "xhigh", model: "Model L" }),
    ],
    [
      "pantry-store-text",
      picked(
        EXECUTOR_IDS.claudeCode,
        { effort: "high", model: "Model M" },
        {
          effort: true,
          model: true,
        },
      ),
    ],
    [
      "pantry-sync",
      picked(EXECUTOR_IDS.claudeCode, { effort: "medium", model: "Model L" }),
    ],
    [
      "pantry-units-reply",
      picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
    ],
    [
      "sample-app",
      picked(
        EXECUTOR_IDS.claudeCode,
        { effort: "medium", model: "Model L" },
        {
          effort: true,
        },
      ),
    ],
    [
      "sample-app-time-line",
      picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
    ],
  ]),
  projects: [
    {
      avatar: { initial: "P", tone: 1 },
      id: "pantry",
      machine: machineIn("studio-mac"),
      name: "Pantry",
      sessions: PANTRY,
      suggestions: [
        "Answer the sync question",
        "Resume the store text",
        "What shipped in 1.8?",
        "Start a Session for a bug",
      ],
      unread: 0,
    },
    {
      avatar: { initial: "H", tone: 2 },
      id: "harbor",
      machine: machineIn("build-linux-1"),
      managerUnread: true,
      name: "Harbor",
      sessions: [
        startedBy(
          row([
            "harbor-sandbox",
            "Verify the payments sandbox config",
            "unread",
            "20m",
          ]),
          STARTED_BY.release,
        ),
        asking(
          row([
            "harbor-deps",
            "Bump the purchases library",
            "needs-you",
            "40m",
          ]),
          "The new major version drops the old receipt check. Should I move to the server-side check now, or pin the current version and open a follow-up?",
          {
            options: [
              {
                hint: "Needs a change on the server before the release.",
                id: "server-check",
                label: "Move to the server-side check now",
              },
              {
                hint: "Keeps the old check until the follow-up lands.",
                id: "pin-version",
                label: "Pin the current version and open a follow-up",
              },
            ],
            recommended: "pin-version",
          },
        ),
        row([
          "harbor-token",
          "Fix the invalid token on feedback",
          "failed",
          "1h",
        ]),
        row([
          "harbor-logging",
          "Stop logging the analytics events",
          "idle",
          "4h",
        ]),
        startedBy(
          row([
            "harbor-budget",
            "Review the budget view",
            "done",
            "1d",
            "beta",
          ]),
          STARTED_BY.budget,
        ),
        row(["harbor-export", "Export reports as spreadsheets", "done", "2d"]),
      ],
      suggestions: [
        "Decide on the purchases library",
        "Why did the token fail?",
        "Review the budget view",
      ],
      unread: 0,
    },
    {
      avatar: { initial: "L", tone: 3 },
      id: "ledger",
      machine: machineIn("cloud-sandbox"),
      name: "Ledger",
      sessions: [],
      unread: 1,
    },
    {
      avatar: { initial: "S", tone: 4 },
      id: "sample-app",
      machine: machineIn("studio-mac"),
      name: "Sample app",
      sessions: [
        row([
          "sample-app-focus",
          "Add a focus timer to the day view",
          "unread",
          "10m",
        ]),
        asking(
          row([
            "sample-app-config",
            "Audit the subscription config",
            "needs-you",
            "30m",
          ]),
          "Two plans share one trial setting. Which one should keep the 14-day trial?",
          {
            options: [
              { id: "monthly", label: "The monthly plan" },
              { id: "yearly", label: "The yearly plan" },
            ],
            recommended: "yearly",
          },
        ),
        row([
          "sample-app-time-line",
          "Fix the current time line after midnight",
          "running",
          "1h",
          "gamma",
        ]),
        startedBy(
          row([
            "sample-app-changelog",
            "Draft the feedback changelog",
            "unread",
            "2h",
          ]),
          STARTED_BY.triage,
        ),
        row([
          "sample-app-webhook",
          "Investigate the notes webhook",
          "idle",
          "21h",
        ]),
        row([
          "sample-app-onboarding",
          "Shorten the onboarding steps",
          "done",
          "2d",
          "beta",
        ]),
      ],
      suggestions: [
        "Pick the plan for the 14-day trial",
        "Check the time line fix",
        "Plan the focus timer",
      ],
      unread: 0,
    },
  ],
  routines: [
    {
      agentId: "agent-release",
      id: "routine-nightly",
      name: "Nightly build check",
      projectId: "pantry",
      schedule: { kind: "cron", summary: "Daily 02:00" },
      state: "active",
    },
    {
      agentId: "agent-triage",
      id: "routine-triage",
      name: "Triage new feedback",
      projectId: "ledger",
      schedule: { kind: "interval", summary: "Every 30m" },
      state: "active",
    },
    {
      agentId: "agent-release",
      id: "routine-tag",
      name: "Draft notes on a release tag",
      projectId: "pantry",
      schedule: { kind: "event", summary: "On release" },
      state: "active",
    },
    {
      id: "routine-changelog",
      name: "Weekly changelog",
      projectId: "sample-app",
      schedule: { kind: "cron", summary: "Mon 09:00" },
      state: "paused",
    },
  ],
  turns: recordOf([
    [
      "harbor-token",
      {
        kind: "failed",
        reason: "The test environment refused the sign-in (401).",
      },
    ],
    ["pantry-store-text", { kind: "paused", resumes: "at 14:00" }],
    [
      "pantry-sync",
      {
        kind: "question",
        ...SYNC_OFFER,
        question: SYNC_QUESTION,
      },
    ],
    [
      "sample-app-time-line",
      { kind: "working", step: "Running the day view tests" },
    ],
  ]),
  usage: [
    { icon: "alpha", id: "usage-alpha", label: "Executor A", percent: 64 },
    { icon: "beta", id: "usage-beta", label: "Executor B", percent: 81 },
    {
      icon: "gamma",
      id: "usage-gamma",
      label: "Executor C",
    },
  ],
  workspaceId: "maia-labs",
  workspaces: [
    { id: "personal", kind: "personal", name: "Personal", needsYou: 2 },
    { id: "maia-labs", name: "Maia Labs", needsYou: 6 },
    { id: "client-work", name: "Client work" },
  ],
});

/**
 * The person's own Workspace: one small Project and the scratch Sessions in
 * no Project, which its home lists. No Agents or Routines beyond the
 * Assistant.
 */
export const PERSONAL_DATA: PreviewData = sampleOf({
  ...PREVIEW_DATA,
  agents: [],
  agentSessions: {},
  inboxUnread: 1,
  looseSessions: [
    asking(
      row([
        "p-taxes",
        "Gather what the tax return still needs",
        "needs-you",
        "2h",
      ]),
      "Upload the laptop receipt, or skip that deduction?",
    ),
    row(["p-trip", "Plan the train trip to Lyon", "idle", "1d"]),
    row([
      "p-reading",
      "Summarise the saved articles on sleep",
      "done",
      "3d",
      "beta",
    ]),
  ],
  projects: [
    {
      avatar: { initial: "W", tone: 1 },
      id: "website",
      name: "Personal website",
      sessions: [
        row(["p-site-photos", "Swap the portfolio photos", "idle", "4d"]),
      ],
      unread: 0,
    },
  ],
  routines: [],
  turns: {},
  workspaceId: "personal",
});

/** TEST DATA. A sample Workspace's data by id ("maia-labs" or "personal"); `undefined` for any other. */
export const workspaceDataOf = (
  workspaceId: string,
): PreviewData | undefined => {
  if (workspaceId === PERSONAL_DATA.workspaceId) return PERSONAL_DATA;
  return workspaceId === PREVIEW_DATA.workspaceId ? PREVIEW_DATA : undefined;
};
