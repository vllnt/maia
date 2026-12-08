import { createHash } from "node:crypto";

import {
  MAX_SESSION_BACKGROUND_JOBS,
  MAX_SESSION_BACKGROUND_LABEL_LENGTH,
  protocolIdentifierSchema,
  type SessionBackgroundJob,
} from "@maiaos/protocol";

/** What a background job is, as the protocol names it. */
export type BackgroundJobKind = SessionBackgroundJob["kind"];

/** How a background job ended. */
export type BackgroundJobEnd = Exclude<
  SessionBackgroundJob["state"],
  "running"
>;

/** A job the harness started that outlives the turn that started it. */
export type BackgroundJobStart = {
  readonly kind: BackgroundJobKind;
  readonly label: string;
  /** The harness's own key of the job; the tracker derives the protocol ID from it. */
  readonly nativeId: string;
  /** When the harness started it, epoch milliseconds; absent means now. */
  readonly startedAt?: number;
};

/**
 * Where an adapter reports its harness's background jobs. `ended` records how
 * a job ended. `released` says the Session no longer owes a wait on those
 * ended jobs: a running turn took their end, or the harness reports no wake
 * for them. The Node releases an ended job whose end a wake turn reports
 * once it queued that turn (`ConversationWake.jobIds`).
 */
export type BackgroundJobSink = {
  readonly ended: (nativeId: string, end: BackgroundJobEnd) => void;
  readonly released: (nativeIds: readonly string[]) => void;
  readonly started: (job: BackgroundJobStart) => void;
};

/** One tracked job; times are epoch milliseconds. */
export type BackgroundJob = {
  readonly endedAt?: number;
  /** Whether the Session still owes a wait on it: running, or ended and not yet reported. */
  readonly held: boolean;
  readonly id: string;
  readonly kind: BackgroundJobKind;
  readonly label: string;
  readonly nativeId: string;
  readonly startedAt: number;
  readonly state: SessionBackgroundJob["state"];
};

/** The most ended jobs a tracker keeps for the list once they no longer hold a wait. */
const MAX_ENDED_KEPT = 8;

/**
 * The protocol ID of a native job key: the key itself when it reads as an
 * identifier, else a digest of it, so a foreign key never reaches a client.
 */
export const backgroundJobId = (nativeId: string): string =>
  protocolIdentifierSchema.safeParse(nativeId).success
    ? nativeId
    : `job_${createHash("sha256").update(nativeId).digest("hex").slice(0, 32)}`;

/** A label a client may show: one line, no control characters, within the bound in UTF-16 units and never cut inside a character pair; the kind when nothing remains. */
export const backgroundJobLabel = (
  text: string,
  kind: BackgroundJobKind,
): string => {
  const line = Array.from(text, (character) =>
    /\p{Cc}|\p{Cf}|\p{Zl}|\p{Zp}/u.test(character) ? " " : character,
  )
    .join("")
    .replaceAll(/\s+/gu, " ")
    .trim();
  const label = line
    .slice(0, MAX_SESSION_BACKGROUND_LABEL_LENGTH)
    .replace(/[\uD800-\uDBFF]$/u, "")
    .trim();
  return label.length === 0 ? kind : label;
};

/**
 * One activation's background jobs as its adapter reports them. It holds
 * the live list a read shows and which jobs still hold the Session's wait;
 * `onChange` runs when the tracker releases a job's end, so the turn worker settles
 * the Session's marks.
 */
export class BackgroundJobs {
  readonly #jobs = new Map<string, BackgroundJob>();

  constructor(
    private readonly onChange: () => void,
    private readonly now: () => number = Date.now,
  ) {}

  readonly sink: BackgroundJobSink = {
    ended: (nativeId, end) => {
      const id = backgroundJobId(nativeId);
      const job = this.#jobs.get(id);
      if (job?.state !== "running") return;
      this.#jobs.set(id, { ...job, endedAt: this.now(), state: end });
    },
    released: (nativeIds) => {
      this.release(nativeIds.map(backgroundJobId));
    },
    started: (start) => {
      const id = backgroundJobId(start.nativeId);
      if (this.#jobs.has(id)) return;
      if (this.running().length >= MAX_SESSION_BACKGROUND_JOBS) return;
      this.#jobs.set(id, {
        held: true,
        id,
        kind: start.kind,
        label: backgroundJobLabel(start.label, start.kind),
        nativeId: start.nativeId,
        startedAt: start.startedAt ?? this.now(),
        state: "running",
      });
    },
  };

  /** Ends the wait on these jobs where they ended; a running job keeps it. */
  release(ids: readonly string[]): void {
    const released = ids.flatMap((id) => {
      const job = this.#jobs.get(id);
      if (job === undefined || job.state === "running" || !job.held) return [];
      this.#jobs.set(id, { ...job, held: false });
      return [id];
    });
    if (released.length === 0) return;
    this.prune();
    this.onChange();
  }

  /** The job a protocol ID names, while the tracker keeps it. */
  find(id: string): BackgroundJob | undefined {
    return this.#jobs.get(id);
  }

  /** The IDs that still hold the Session's wait: a mark on any other job no longer holds. */
  held(): readonly string[] {
    return [...this.#jobs.values()]
      .filter(({ held }) => held)
      .map(({ id }) => id);
  }

  /** Running jobs first, oldest first; then ended ones, newest first; within the protocol bound. */
  list(): readonly BackgroundJob[] {
    const jobs = [...this.#jobs.values()];
    const ended = jobs
      .filter(({ state }) => state !== "running")
      .toSorted((left, right) => (right.endedAt ?? 0) - (left.endedAt ?? 0));
    return [...this.running(), ...ended].slice(0, MAX_SESSION_BACKGROUND_JOBS);
  }

  private running(): readonly BackgroundJob[] {
    return [...this.#jobs.values()]
      .filter(({ state }) => state === "running")
      .toSorted((left, right) => left.startedAt - right.startedAt);
  }

  /** Drops the oldest ended jobs past the kept count, never one that still holds a wait. */
  private prune(): void {
    const spent = [...this.#jobs.values()]
      .filter(({ held, state }) => state !== "running" && !held)
      .toSorted((left, right) => (left.endedAt ?? 0) - (right.endedAt ?? 0));
    spent
      .slice(0, Math.max(0, spent.length - MAX_ENDED_KEPT))
      .forEach(({ id }) => {
        this.#jobs.delete(id);
      });
  }
}
