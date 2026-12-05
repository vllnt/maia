import type { Session, SessionListResult } from "@maiaos/sdk";

type Status = NonNullable<Session["status"]>;

type Attention = NonNullable<
  SessionListResult["attention"]
>[number]["attention"];

/**
 * The Projects the test Node holds; a name gives its slug in the sidebar.
 * `load` holds more of every list than one page of it, under the longest
 * names the Node takes.
 */
export const PROJECTS = {
  docs: { name: "Docs fixture", slug: "docs-fixture" },
  load: {
    name: "Load fixture with a Project name long enough to run past every column that shows it",
    slug: "load-fixture-with-a-project-name-long-enough-to-run-past-every-column-that-shows-it",
  },
  web: { name: "Web fixture", slug: "web-fixture" },
} as const;

export type ProjectKey = keyof typeof PROJECTS;

export type SessionKey =
  | "approve"
  | "broken"
  | "compact"
  | "docsMain"
  | "main"
  | "plan"
  | "question"
  | "review"
  | "shipped"
  | "work";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How the seed runs a Session on the stand-in Codex (`codex-driver.ts`):
 * each entry is one turn's words, in order. A Session without turns is a
 * record the Node lists and never started.
 */
export type Run = {
  readonly turns: readonly string[];
  /** A coding Session in its own worktree: no other kind asks a person. */
  readonly worktree?: true;
};

/**
 * One Session of the test Node and what the page sees of it. `run` makes it
 * real: the seed starts it and runs its turns. `faked.ts` sets the status,
 * age, harness and history below on the list the older `/sessions` specs
 * read; the shell specs read what the Node holds.
 */
export type Fixture = {
  /** How long before the read the Session last changed, in milliseconds. */
  readonly age: number;
  readonly attention?: Attention;
  readonly key: SessionKey;
  readonly project: ProjectKey;
  readonly run?: Run;
  readonly status: Status;
  readonly title: string;
};

/** The reply the stand-in gives a plain turn. */
export const replyTo = (words: string) => `Heard: ${words}`;

/** The stand-in Codex's reply to words sent with images of these media types. */
export const replyWithImages = (words: string, mediaTypes: readonly string[]) =>
  `Heard: ${words} [images: ${mediaTypes.join(", ")}]`;

/** The stand-in Codex's reply to a turn that carried pages or drawings, by file name. */
export const replyWithFiles = (words: string, names: readonly string[]) =>
  `Heard: ${words} [files: ${names.join(", ")}]`;

/** A long line of code with no break, for the transcript's overflow checks. */
export const LONG_CODE_LINE = `const ${"veryLongIdentifier".repeat(12)} = await readTheWholeFile("apps/web/src/preview-shell/frame/a/deeply/nested/folder/with/a/long/path/component.tsx");`;

/** The words of the long transcript's turns: long prose, a long path and a long code line. */
export const LONG_TURNS: readonly string[] = [
  "Summarize the repository",
  `Read ${"apps/web/src/a/deeply/nested/folder/".repeat(4)}file-with-a-long-name.tsx and explain it`,
  `Explain this line: ${LONG_CODE_LINE}`,
  ...Array.from(
    { length: 9 },
    (_, index) =>
      `Step ${String(index + 1)}: ${"keep reading the next part of the change and report what it does. ".repeat(4).trim()}`,
  ),
];

/** In creation order: the last Session of each Project is its major one. */
export const FIXTURES: readonly Fixture[] = [
  {
    age: 12 * HOUR,
    key: "review",
    project: "web",
    run: { turns: ["Review the pull request"] },
    status: "idle",
    title: "Review the pull request",
  },
  {
    age: 3 * DAY,
    key: "shipped",
    project: "web",
    status: "done",
    title: "Update the docs",
  },
  {
    age: 3 * HOUR,
    key: "compact",
    project: "web",
    status: "compacting",
    title: "Index the changelog",
  },
  {
    age: HOUR,
    key: "broken",
    project: "web",
    run: { turns: ["Fail: run the flaky test"] },
    status: "error",
    title: "Fix the flaky test",
  },
  {
    age: 19 * MINUTE,
    key: "approve",
    project: "web",
    status: "approval",
    title: "Approve the migration",
  },
  {
    age: 4 * MINUTE,
    key: "work",
    project: "web",
    run: { turns: ["Read the parser", "Refactor the parser"] },
    status: "working",
    title: "Refactor the parser",
  },
  {
    age: 5 * MINUTE,
    key: "main",
    project: "web",
    run: { turns: LONG_TURNS },
    status: "idle",
    title: "Web app thread",
  },
  {
    age: 8 * MINUTE,
    key: "question",
    project: "docs",
    run: { turns: ["Ask: Ship the docs today?"], worktree: true },
    status: "question",
    title: "Answer the question",
  },
  {
    age: 25 * MINUTE,
    attention: "approval_pending",
    key: "plan",
    project: "docs",
    status: "idle",
    title: "Approve the plan",
  },
  {
    age: 2 * HOUR,
    key: "docsMain",
    project: "docs",
    run: { turns: ["Outline the docs"] },
    status: "idle",
    title: "Docs thread",
  },
];

/** What the Threads pane counts for the Web Project: its Sessions but the major one. */
export const WEB_THREADS = {
  done: 1,
  idle: 1,
  needsYou: 2,
  working: 2,
} as const;

/** The largest page the shell asks the Node for, on every list (`src/**`: `PAGE_SIZE`). */
export const UI_PAGE_SIZE = 100;

/** How much of each kind the Load Project holds: more than one page of every list. */
export const LOAD_COUNT = UI_PAGE_SIZE + 5;

/** The longest Session title the Node takes (80 characters). */
export const LONG_TITLE =
  "A Session title as long as the Node allows, so every row has to cut it off";

/** The longest display name the Node takes for an Agent or a Routine (128 characters). */
export const longName = (kind: string) =>
  `${kind} with a name as long as the Node allows, so each row, card and header that shows it has to cut it off cleanly at the end`.slice(
    0,
    128,
  );

/** The longest goal title a board keeps: the first 120 characters of the goal's text (`MAX_BOARD_TASK_TITLE_LENGTH`). */
export const GOAL_TITLE_LENGTH = 120;

/** A numbered item of the Load Project, padded so the names sort in creation order. */
export const loadName = (kind: string, index: number) =>
  `${kind} ${String(index + 1).padStart(3, "0")}`;

/** The Agents the seed creates in the Web Project, by key. */
export const AGENTS = {
  reviewer: {
    instruction: "Review the open pull requests every morning.",
    name: "Reviewer",
  },
  triager: {
    instruction: "Triage the new issues and label them.",
    name: "Triager",
  },
} as const;

/** The Routines the seed creates, by key. */
export const ROUTINES = {
  digest: {
    name: "Yearly digest",
    prompt: "Summarize the year of merged changes.",
  },
  triage: { name: "Morning triage", prompt: "Triage the open issues." },
} as const;

/** The goals the seed puts on the Web Project's board, by key. */
export const GOALS = {
  assigned: "Ship the settings page",
  done: "Write the release notes",
  open: "Cut the bundle size",
  started: "Migrate the parser to the new grammar",
} as const;

/**
 * The containers the seed creates: the shell calls them Workspaces (an
 * organisation that holds Projects). `team` holds one Project made by name
 * alone; `long` has the longest name the Node takes and no Project.
 */
export const CONTAINERS = {
  long: { name: longName("Workspace") },
  team: { name: "Fixture team", project: "Team plan" },
} as const;
