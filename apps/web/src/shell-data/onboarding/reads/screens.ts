import type {
  ExecutorsView,
  ImportView,
  Loadable,
  MachinesView,
  OnboardingFacts,
  ProjectRow,
  ProjectsView,
} from "../../../preview-shell/onboarding";
import {
  BLOCKED,
  executorRowsOf,
  factsOf,
  harnessRowsOf,
  importViewOf,
  machinesViewOf,
  projectsViewOf,
} from "../view";

import type { Answer, OnboardingReading } from "./reads";

/** Where a read of the whole onboarding stands: not answered yet, or answered part by part. */
export type Reading =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: OnboardingReading };

const LOADING = { status: "loading" } as const;

/** A part as its step shows it; a busy Node before any answer leaves the step waiting, never "did not answer". */
const loadable = <TValue, TView>(
  answer: Answer<TValue>,
  view: (value: TValue) => TView,
): Loadable<TView> => {
  if (answer.ok) return { status: "ready", value: view(answer.value) };
  return answer.busy === true
    ? LOADING
    : { status: "failed", text: answer.text };
};

const valueOf = <TValue>(answer: Answer<TValue>): TValue | undefined =>
  answer.ok ? answer.value : undefined;

/** The Executors step: detection and the accounts; a missing harness inventory is the step's own note. */
export const executorsOf = (reading: Reading): Loadable<ExecutorsView> => {
  if (reading.status === "loading") return LOADING;
  const { connections, detected, harnesses, now } = reading.value;
  return loadable(detected, (result) => ({
    executors: executorRowsOf(result, valueOf(connections) ?? [], now),
    harnesses: loadable(harnesses, harnessRowsOf),
    signIn: BLOCKED.signIn,
  }));
};

export const importOf = (
  reading: Reading,
  attest: boolean,
): Loadable<ImportView> =>
  reading.status === "loading"
    ? LOADING
    : loadable(reading.value.discovery, (result) =>
        importViewOf(result, attest),
      );

export const projectsOf = (reading: Reading): Loadable<ProjectsView> =>
  reading.status === "loading"
    ? LOADING
    : loadable(reading.value.projects, (items) =>
        projectsViewOf(items, valueOf(reading.value.discovery)),
      );

export const machinesOf = (reading: Reading): Loadable<MachinesView> =>
  reading.status === "loading"
    ? LOADING
    : loadable(reading.value.remote, machinesViewOf);

/** The facts the progress counts; a part the Node did not give stays unknown, never 0. */
export const onboardingFactsOf = (reading: Reading): OnboardingFacts => {
  if (reading.status === "loading") return {};
  const { connections, discovery, now, projects, remote } = reading.value;
  const found = valueOf(discovery);
  const machines = valueOf(remote);
  const accounts = valueOf(connections);
  const listed = valueOf(projects);
  return factsOf({
    ...(accounts === undefined ? {} : { connections: accounts }),
    ...(found === undefined ? {} : { discovery: found }),
    now,
    ...(listed === undefined ? {} : { projects: listed.length }),
    ...(machines === undefined ? {} : { remote: machines }),
  });
};

/** The names of the ready machines, to see a new one arrive. */
export const readyMachines = (reading: Reading): ReadonlySet<string> =>
  new Set(
    reading.status === "loading"
      ? []
      : (valueOf(reading.value.remote)?.nodes ?? [])
          .filter(({ state }) => state === "ready")
          .map(({ name }) => name),
  );

/**
 * The Projects step with the registrations this page sent: each shows at
 * once, pending until the Node answers, and leaves once the Node's own list
 * holds it (by id) or the Node refused it (the caller drops it).
 */
export const withPending = (
  view: Loadable<ProjectsView>,
  sent: readonly ProjectRow[],
): Loadable<ProjectsView> => {
  if (view.status !== "ready") return view;
  const listed = new Set(view.value.projects.map(({ id }) => id));
  const paths = new Set(sent.map(({ path }) => path));
  return {
    status: "ready",
    value: {
      ...view.value,
      projects: [
        ...view.value.projects,
        ...sent.filter(({ id }) => !listed.has(id)),
      ],
      suggestions: view.value.suggestions.filter(
        ({ path }) => !paths.has(path),
      ),
    },
  };
};
