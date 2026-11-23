import type { GoalRecord } from "./records.js";

/** The block a turn leads with and the goal revision it carries. */
export type GoalDelivery = {
  readonly block: string;
  readonly revision: string;
};

/**
 * What the next turn of a live executor conversation carries of the Session's
 * goal. `delivered` is the revision that conversation last received. The
 * block is due on its first turn and on the first turn after the revision
 * moves; a cleared goal sends one cleared block and then nothing; a Session
 * that never had a goal sends none.
 */
export const goalDeliveryFor = (
  record?: GoalRecord,
  delivered?: string,
): GoalDelivery | undefined => {
  if (record === undefined || record.revision === delivered) return undefined;
  return {
    block:
      record.goal === undefined
        ? `<maia-goal revision="${record.revision}" cleared="true"></maia-goal>`
        : `<maia-goal revision="${record.revision}">\n${record.goal.text}\n</maia-goal>`,
    revision: record.revision,
  };
};
