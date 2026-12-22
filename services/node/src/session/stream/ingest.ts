import { Effect } from "effect";

import type { Entry, HubContext, SessionStreamIngest } from "./context.js";
import { markDirty } from "./pending.js";
import { SessionStreamState } from "./state/index.js";

/**
 * Runs `use` on the Session's entry in one synchronous step, so no lane can
 * retire the entry between the lookup and the registration.
 */
export const withEntry = <TValue>(
  context: HubContext,
  sessionId: string,
  use: (entry: Entry) => TValue,
) =>
  Effect.gen(function* () {
    const head = context.entries.has(sessionId)
      ? 0
      : yield* context.store.readSessionStreamHead(sessionId);
    return yield* Effect.sync(() => {
      const existing = context.entries.get(sessionId);
      if (existing !== undefined) return use(existing);
      // Read the memo here: an entry that retired after the head read above
      // recorded its last sequence, which the store may not hold yet.
      const entry: Entry = {
        ingests: 0,
        state: new SessionStreamState({
          epoch: context.epoch,
          lastSequence: Math.max(
            head,
            context.lastAssigned.get(sessionId) ?? 0,
          ),
          now: context.now,
          sessionId,
        }),
        subscribers: new Set(),
      };
      context.entries.set(sessionId, entry);
      return use(entry);
    });
  });

/** The first start of a turn the stop cut, in this epoch, is its resume. */
const resumedMark = (
  context: HubContext,
  turnId: string,
): "node_restart" | undefined =>
  context.resumable.delete(turnId) ? "node_restart" : undefined;

/** How the scheduler reports a turn's start, end or suspension to the stream. */
const turnReports = (
  context: HubContext,
  entry: Entry,
  after: () => void,
): Omit<SessionStreamIngest, "items" | "settled"> => ({
  turnCompleted: (status, failure) => {
    entry.state.turnCompleted(status, failure);
    after();
  },
  turnStarted: (turnId) => {
    entry.state.turnStarted(turnId, resumedMark(context, turnId));
    after();
  },
  turnSuspended: () => {
    entry.state.suspend();
    after();
  },
});

const ingestFor = (context: HubContext, entry: Entry): SessionStreamIngest => {
  const after = (): void => {
    markDirty(context, entry);
  };
  return {
    items: {
      itemCompleted: (input) => {
        entry.state.itemCompleted(input);
        after();
      },
      itemDelta: (input) => {
        entry.state.itemDelta(input);
        after();
      },
      itemStarted: (input) => {
        entry.state.itemStarted(input);
        after();
      },
    },
    ...turnReports(context, entry, after),
  };
};

export const openIngest = (context: HubContext, sessionId: string) =>
  Effect.acquireRelease(
    withEntry(context, sessionId, (entry) => {
      entry.ingests += 1;
      return entry;
    }),
    (entry) =>
      context.stopping.pipe(
        Effect.map((stopping) => {
          if (stopping) entry.state.suspend();
          else entry.state.close();
          entry.ingests -= 1;
          markDirty(context, entry);
        }),
      ),
  ).pipe(Effect.map((entry) => ingestFor(context, entry)));
