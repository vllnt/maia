import type { Session, SessionListResult } from "@maiaos/sdk";

type Status = NonNullable<Session["status"]>;

type Attention = NonNullable<
  SessionListResult["attention"]
>[number]["attention"];

/** The two Projects the test Node holds; a name gives its slug in the sidebar. */
export const PROJECTS = {
  docs: { name: "Docs fixture", slug: "docs-fixture" },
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
 * One Session of the test Node and what the page sees of it. The test Node
 * cannot start a process, so every Session is a real, idle record that the
 * Node lists. `faked.ts` sets the status, age, harness and history below on
 * the list the page reads.
 */
export type Fixture = {
  /** How long before the read the Session last changed, in milliseconds. */
  readonly age: number;
  readonly attention?: Attention;
  readonly key: SessionKey;
  readonly project: ProjectKey;
  readonly status: Status;
  readonly title: string;
};

/** In creation order: the last Session of each Project is its major one. */
export const FIXTURES: readonly Fixture[] = [
  {
    age: 12 * HOUR,
    key: "review",
    project: "web",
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
    status: "working",
    title: "Refactor the parser",
  },
  {
    age: 5 * MINUTE,
    key: "main",
    project: "web",
    status: "idle",
    title: "Web app thread",
  },
  {
    age: 8 * MINUTE,
    key: "question",
    project: "docs",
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
