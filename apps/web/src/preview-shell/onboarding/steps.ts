import { Effect, Option, Schema } from "effect";

import { readKey, writeKey } from "../../browser-store";

export const STEP_IDS = [
  "executors",
  "import",
  "projects",
  "machines",
  "done",
] as const;

export type StepId = (typeof STEP_IDS)[number];

export type StepStatus = "complete" | "skipped" | "todo";

/** The title and one-line purpose of each step. */
export const STEP_TEXT: Readonly<
  Record<StepId, { readonly lead: string; readonly title: string }>
> = {
  done: {
    lead: "What this Node holds now, and where to start.",
    title: "Done",
  },
  executors: {
    lead: "The coding CLIs on this Node's machine, and the accounts Sessions run on.",
    title: "Connect executors",
  },
  import: {
    lead: "Sessions the CLIs ran on this machine, grouped by repository. Pick what to bring in.",
    title: "Import",
  },
  machines: {
    lead: "Other machines this Node runs Sessions on.",
    title: "Machines",
  },
  projects: {
    lead: "The Git repositories Maia works in.",
    title: "Projects",
  },
};

/** What the Node holds that decides which steps are complete; a count the Node did not give is absent (unknown), never 0. */
export type OnboardingFacts = {
  /** Sessions Maia adopted from the CLIs (`adoptedSessionId` in discovery). */
  readonly adopted?: number;
  readonly machines?: number;
  readonly projects?: number;
  /** Accounts a new Session can run on now. */
  readonly usableAccounts?: number;
};

/** A count the Node gave, above 0. */
const some = (count?: number) => count !== undefined && count > 0;

const COMPLETE: Readonly<
  Record<Exclude<StepId, "done">, (facts: OnboardingFacts) => boolean>
> = {
  executors: ({ usableAccounts }) => some(usableAccounts),
  import: ({ adopted }) => some(adopted),
  machines: ({ machines }) => some(machines),
  projects: ({ projects }) => some(projects),
};

/**
 * Where each step stands. A step is complete from the Node's state alone, so
 * the progress survives a reload, another browser and another person; a
 * skip is this browser's. Done completes when every other step is complete
 * or skipped.
 */
export const progressOf = (
  facts: OnboardingFacts,
  skipped: ReadonlySet<StepId>,
): Readonly<Record<StepId, StepStatus>> => {
  const statusOf = (id: Exclude<StepId, "done">): StepStatus => {
    if (COMPLETE[id](facts)) return "complete";
    return skipped.has(id) ? "skipped" : "todo";
  };
  const steps = {
    executors: statusOf("executors"),
    import: statusOf("import"),
    machines: statusOf("machines"),
    projects: statusOf("projects"),
  };
  const settled = Object.values(steps).every((status) => status !== "todo");
  return { ...steps, done: settled ? "complete" : "todo" };
};

/** The count of steps before Done that are complete or skipped. */
export const settledCount = (
  progress: Readonly<Record<StepId, StepStatus>>,
): number =>
  STEP_IDS.filter((id) => id !== "done" && progress[id] !== "todo").length;

/** Where a returning person resumes: the first step still to do, else Done. */
export const resumeStep = (
  progress: Readonly<Record<StepId, StepStatus>>,
): StepId => STEP_IDS.find((id) => progress[id] === "todo") ?? "done";

/** The step after `id`, or Done. */
export const nextStep = (id: StepId): StepId =>
  STEP_IDS[STEP_IDS.indexOf(id) + 1] ?? "done";

/** A Node with no Project opens onboarding first, unless this browser dismissed it. */
export const needsOnboarding = (projects: number, dismissed: boolean) =>
  projects === 0 && !dismissed;

/** Where this browser keeps the steps it skipped. */
export const SKIPPED_KEY = "maia.onboarding.skipped";
const DISMISSED_KEY = "maia.onboarding.dismissed";

const storedSteps = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Unknown)),
);

/** The skipped steps from their stored text; anything unreadable is none. */
export const decodeSkipped = (stored?: string): ReadonlySet<StepId> =>
  new Set<StepId>(
    Option.getOrElse(storedSteps(stored), (): readonly unknown[] => []).filter(
      (value): value is StepId =>
        (STEP_IDS as readonly unknown[]).includes(value),
    ),
  );

/** Keeps the skipped steps; a store that refuses keeps nothing. */
export const writeSkipped = (skipped: ReadonlySet<StepId>) =>
  writeKey(SKIPPED_KEY, JSON.stringify([...skipped]));

/** Whether this browser closed onboarding with "Skip setup". */
export const readDismissed = Effect.map(
  readKey(DISMISSED_KEY),
  (stored) => stored === "1",
);

export const writeDismissed = (dismissed: boolean) =>
  writeKey(DISMISSED_KEY, dismissed ? "1" : "0");
