"use client";

import type { SessionBackgroundListResult } from "@maiaos/protocol";
import { cn } from "@vllnt/ui";

import { FOCUS_RING, HomeSection, META_TEXT, MUTED, PAD_X } from "../../dock";
import { type ChangeFlow, FlowDialog, FlowOutcome } from "../../node-flow";

import { backgroundOf, type JobLine } from "./background";

const LIST = cn(META_TEXT, PAD_X);

const STOP_BUTTON = cn(
  FOCUS_RING,
  "min-h-11 shrink-0 hover:underline disabled:opacity-50 md:min-h-7",
);

const Job = ({
  busy,
  job,
  stopJob,
}: {
  readonly busy: boolean;
  readonly job: JobLine;
  readonly stopJob?: ChangeFlow<string> | undefined;
}) => (
  <li className="flex items-start justify-between gap-x-3 py-1">
    <div className="min-w-0">
      <p className="[overflow-wrap:anywhere]">{job.label}</p>
      <p className={MUTED}>
        {[job.kind, job.state, job.started].filter(Boolean).join(" · ")}
        {job.waits ? (
          <span className="ml-1.5 rounded border border-current px-1">
            Waits
          </span>
        ) : null}
      </p>
      {job.stop === "held" ? (
        <p className={MUTED}>This harness cannot stop one job alone.</p>
      ) : null}
    </div>
    {job.stop === "offered" && stopJob !== undefined ? (
      <button
        aria-label={`Stop ${job.label}`}
        className={STOP_BUTTON}
        disabled={busy}
        onClick={() => {
          stopJob.ask(job.id);
        }}
        type="button"
      >
        Stop
      </button>
    ) : null}
  </li>
);

/**
 * The jobs the Session's harness runs past its turn, running first: what
 * each is, where it stands, its age and whether the Session waits on it.
 * A running job the harness can stop alone has Stop, which previews the
 * stop and asks the person to confirm it.
 */
export const BackgroundJobs = ({
  background,
  now,
  stopJob,
}: {
  readonly background?: SessionBackgroundListResult | undefined;
  readonly now: number;
  readonly stopJob?: ChangeFlow<string> | undefined;
}) => {
  if (background === undefined) return null;
  const view = backgroundOf(background, now);
  if (view.status === "observed" && view.jobs.length === 0) return null;
  const step = stopJob?.state.step;
  const busy = step === "previewing" || step === "confirming";
  return (
    <HomeSection title="Background jobs">
      {view.status === "unobserved" ? (
        <p className={cn(LIST, MUTED)}>
          No harness of this Session runs on this Node, so its background jobs
          do not show here.
        </p>
      ) : (
        <div className={LIST}>
          <ul>
            {view.jobs.map((job) => (
              <Job busy={busy} job={job} key={job.id} stopJob={stopJob} />
            ))}
          </ul>
          {stopJob === undefined ? null : (
            <>
              <FlowOutcome state={stopJob.state} />
              <FlowDialog controls={stopJob} label="Stop job" />
            </>
          )}
        </div>
      )}
    </HomeSection>
  );
};
