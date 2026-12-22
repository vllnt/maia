import type {
  SessionBackgroundCancelPreviewResult,
  SessionBackgroundJob,
  SessionBackgroundListResult,
} from "@maiaos/protocol";

import { STATE_WORDS } from "../../../words";
import { agoOf } from "../../project-page";
import type { Review } from "../../skills";

const KIND_WORDS: Readonly<Record<SessionBackgroundJob["kind"], string>> = {
  monitor: "Monitor",
  shell: "Shell",
  task: "Task",
};

const STATE_OF: Readonly<Record<SessionBackgroundJob["state"], string>> = {
  completed: STATE_WORDS.finished,
  failed: STATE_WORDS.failed,
  running: "Running",
  stopped: "Stopped",
};

/** One job as the Session tab lists it. */
export type JobLine = {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly running: boolean;
  readonly started: string;
  readonly state: string;
  /** Offered: the harness can stop this job alone; held: it runs, but the harness offers no stop for one job. */
  readonly stop: "held" | "none" | "offered";
  /** The Session waits on it. */
  readonly waits: boolean;
};

/** What the Background jobs section shows: no harness the Node sees, or the jobs in the Node's order (running first). */
export type BackgroundView =
  | { readonly jobs: readonly JobLine[]; readonly status: "observed" }
  | { readonly status: "unobserved" };

const stopOf = (job: SessionBackgroundJob): JobLine["stop"] => {
  if (job.state !== "running") return "none";
  return job.stoppable ? "offered" : "held";
};

/** The section's view of one `session.background.list` answer, ages counted from `now` (ms). */
export const backgroundOf = (
  list: SessionBackgroundListResult,
  now: number,
): BackgroundView =>
  list.observed
    ? {
        jobs: list.jobs.map((job) => ({
          id: job.id,
          kind: KIND_WORDS[job.kind],
          label: job.label,
          running: job.state === "running",
          started: agoOf(job.startedAt, now),
          state: STATE_OF[job.state],
          stop: stopOf(job),
          waits: job.marked,
        })),
        status: "observed",
      }
    : { status: "unobserved" };

/** The count of listed jobs that run now. */
export const runningJobsOf = (list: SessionBackgroundListResult): number =>
  list.jobs.filter((job) => job.state === "running").length;

/**
 * A row's line with its running background jobs: "Working · 2 background
 * jobs" in place of the bare "Working", after the turn's own line while a
 * turn says what it does, and the line alone with none running.
 */
export const backgroundLineOf = (line: string, running: number): string => {
  if (running <= 0) return line;
  const jobs = `${String(running)} background ${running === 1 ? "job" : "jobs"}`;
  return `${line === "" ? STATE_WORDS.working : line} · ${jobs}`;
};

/** The dialog that repeats the Node's preview of a stop. */
export const stopReviewOf = ({
  job,
}: Pick<SessionBackgroundCancelPreviewResult, "job">): Review => ({
  confirm: "Stop job",
  description: `${KIND_WORDS[job.kind]} job “${job.label}”. The harness ends it now${job.marked ? ", and the Session stops waiting on it" : ""}.`,
  title: "Stop this background job?",
});

/** The line after the Node took the stop. */
export const STOP_SENT =
  "Stop sent. The job shows as stopped once the harness reports it.";
