import type {
  SessionBackgroundJob,
  SessionBackgroundListResult,
} from "@maiaos/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ChangeFlow } from "../../node-flow";
import type { FlowState } from "../../skills";

import {
  backgroundLineOf,
  backgroundOf,
  runningJobsOf,
  stopReviewOf,
} from "./background";
import { BackgroundJobs } from "./background-section";

const NOW = Date.parse("2026-12-07T10:30:00.000Z");
const AT = "2026-12-07T10:00:00.000Z";

const job = (
  id: string,
  fields: Partial<SessionBackgroundJob> = {},
): SessionBackgroundJob => ({
  id,
  kind: "shell",
  label: `Job ${id}`,
  marked: false,
  startedAt: AT,
  state: "running",
  stoppable: false,
  ...fields,
});

const listOf = (
  jobs: readonly SessionBackgroundJob[],
  observed = true,
): SessionBackgroundListResult => ({
  jobs,
  method: "session.background.list",
  observed,
  observedAt: AT,
  sessionId: "session_one",
});

const LIST = listOf([
  job("job_watch", { kind: "monitor", marked: true, stoppable: true }),
  job("job_build"),
  job("job_old", { endedAt: AT, kind: "task", state: "failed" }),
]);

const flowIn = (state: FlowState): ChangeFlow<string> => ({
  ask: vi.fn(),
  onAsk: vi.fn(),
  onCancel: vi.fn(),
  onConfirm: vi.fn(),
  state,
});

describe("the Background jobs view", () => {
  it("names each job's kind, state, age and wait, and offers Stop where the harness can stop it alone", () => {
    const view = backgroundOf(LIST, NOW);
    expect(view).toEqual({
      jobs: [
        {
          id: "job_watch",
          kind: "Monitor",
          label: "Job job_watch",
          running: true,
          started: "30 min ago",
          state: "Running",
          stop: "offered",
          waits: true,
        },
        expect.objectContaining({ id: "job_build", stop: "held" }),
        expect.objectContaining({
          kind: "Task",
          state: "Failed",
          stop: "none",
        }),
      ],
      status: "observed",
    });
    expect(backgroundOf(listOf([], false), NOW)).toEqual({
      status: "unobserved",
    });
    expect(runningJobsOf(LIST)).toBe(2);
  });

  it("says a row's running jobs after its line, singular for one, and leaves a line with none alone", () => {
    expect(backgroundLineOf("Working", 1)).toBe("Working · 1 background job");
    expect(backgroundLineOf("Working", 3)).toBe("Working · 3 background jobs");
    expect(backgroundLineOf("", 2)).toBe("Working · 2 background jobs");
    expect(backgroundLineOf("Running the tests", 2)).toBe(
      "Running the tests · 2 background jobs",
    );
    expect(backgroundLineOf("Working", 0)).toBe("Working");
  });

  it("repeats the job in the stop's dialog, and says when the Session stops waiting on it", () => {
    expect(stopReviewOf({ job: LIST.jobs[0] ?? job("none") })).toEqual({
      confirm: "Stop job",
      description:
        "Monitor job “Job job_watch”. The harness ends it now, and the Session stops waiting on it.",
      title: "Stop this background job?",
    });
    expect(stopReviewOf({ job: job("job_build") }).description).toBe(
      "Shell job “Job job_build”. The harness ends it now.",
    );
  });
});

describe("the Background jobs section", () => {
  it("lists the jobs with one Stop, for the job the harness can stop alone", () => {
    const markup = renderToStaticMarkup(
      <BackgroundJobs
        background={LIST}
        now={NOW}
        stopJob={flowIn({ step: "idle" })}
      />,
    );
    expect(markup).toContain("Background jobs");
    expect(markup).toContain("Monitor · Running · 30 min ago");
    expect(markup).toContain("Waits");
    expect(markup.match(/aria-label="Stop /gu)).toHaveLength(1);
    expect(markup).toContain('aria-label="Stop Job job_watch"');
    expect(markup).toContain("This harness cannot stop one job alone.");
  });

  it("holds Stop while the Node previews, and shows the Node's answer", () => {
    expect(
      renderToStaticMarkup(
        <BackgroundJobs
          background={LIST}
          now={NOW}
          stopJob={flowIn({ step: "previewing" })}
        />,
      ),
    ).toMatch(/aria-label="Stop Job job_watch"[^>]*disabled=""/u);
    expect(
      renderToStaticMarkup(
        <BackgroundJobs
          background={LIST}
          now={NOW}
          stopJob={flowIn({ step: "failed", text: "Refused." })}
        />,
      ),
    ).toContain('role="alert"');
  });

  it("says the Node sees no harness instead of a list, and shows nothing for no job or no read", () => {
    expect(
      renderToStaticMarkup(
        <BackgroundJobs background={listOf([], false)} now={NOW} />,
      ),
    ).toContain("No harness of this Session runs on this Node");
    expect(
      renderToStaticMarkup(
        <BackgroundJobs background={listOf([])} now={NOW} />,
      ),
    ).toBe("");
    expect(renderToStaticMarkup(<BackgroundJobs now={NOW} />)).toBe("");
  });
});
