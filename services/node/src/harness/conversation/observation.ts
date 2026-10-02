import type {
  ManagedProcessSnapshot,
  ResourceValue,
} from "../../runtime/process/resource/contract/contract.js";

const MAX_EVENT_KIND_LENGTH = 128;

/** Activity an adapter records from its native event stream, never content. */
export type ConversationActivity = {
  readonly declinedRequests: number;
  readonly eventCount: number;
  readonly lastEventAt?: number;
  readonly lastEventKind?: string;
};

/** An unmeasurable value is absent, never reported as zero. */
export type ConversationProcessUsage = {
  readonly cpuTimeMilliseconds?: number;
  readonly processCount?: number;
  readonly rssBytes?: number;
  readonly wallTimeMilliseconds?: number;
};

export type ConversationObservation = {
  readonly activity: ConversationActivity;
  readonly process?: ConversationProcessUsage;
};

export type RuntimeTurnObservation = {
  readonly runtimeTurnId: string;
  readonly startedAt: number;
  readonly turnId: string;
};

/** One live Session as its scheduler sees it; times are epoch milliseconds. */
export type RuntimeSessionObservation = {
  readonly observation?: ConversationObservation;
  readonly runtimeThreadId: string;
  readonly sessionId: string;
  readonly startedAt: number;
  readonly turn?: RuntimeTurnObservation;
};

/** Counts native runtime records so a stalled turn is visible from outside. */
export class ConversationActivityTracker {
  #declinedRequests = 0;
  #eventCount = 0;
  #lastEventAt: number | undefined;
  #lastEventKind: string | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  declined(kind: string): void {
    this.#declinedRequests += 1;
    this.record(kind);
  }

  record(kind: string): void {
    this.#eventCount += 1;
    this.#lastEventAt = this.now();
    const bounded = kind.slice(0, MAX_EVENT_KIND_LENGTH);
    this.#lastEventKind = bounded.length === 0 ? undefined : bounded;
  }

  snapshot(): ConversationActivity {
    return {
      declinedRequests: this.#declinedRequests,
      eventCount: this.#eventCount,
      ...(this.#lastEventAt === undefined
        ? {}
        : { lastEventAt: this.#lastEventAt }),
      ...(this.#lastEventKind === undefined
        ? {}
        : { lastEventKind: this.#lastEventKind }),
    };
  }
}

const PROCESS_USAGE_FIELDS = [
  "cpuTimeMilliseconds",
  "processCount",
  "rssBytes",
  "wallTimeMilliseconds",
] as const;

/** Maps the resource manager's target-tree sample to observable usage. */
export const conversationProcessUsage = (
  snapshot: ManagedProcessSnapshot,
): ConversationProcessUsage =>
  Object.fromEntries(
    PROCESS_USAGE_FIELDS.flatMap((field) => {
      const value: ResourceValue<number> = snapshot.target[field];
      return value.state === "available"
        ? [[field, Math.max(0, Math.round(value.value))]]
        : [];
    }),
  );
