import type { SessionGoal } from "@maiaos/protocol";

import type { GoalRecord } from "../records/index.js";

/** The block a turn leads with and the goal revision it carries. */
export type GoalDelivery = {
  readonly block: string;
  readonly revision: string;
};

/**
 * The goal as the agent reads it: the text, then each definition-of-done line
 * with whether a person or the parent marked it done and the command that
 * checks it. The version names which edit of the goal this is. A state other
 * than `active` is an attribute; the agent never marks a line itself.
 */
const goalBlock = ({
  dod,
  revision,
  state,
  text,
  version,
}: SessionGoal): string => {
  const stateAttribute = state === "active" ? "" : ` state="${state}"`;
  const lines = dod.map(
    ({ done, line, run, text: lineText }) =>
      `${String(line)}. [${done === null ? " " : "x"}] ${lineText}${run === undefined ? "" : ` Check: \`${run}\``}`,
  );
  const dodBlock =
    lines.length === 0 ? "" : `\n<maia-dod>\n${lines.join("\n")}\n</maia-dod>`;
  return `<maia-goal revision="${revision}" version="${String(version)}"${stateAttribute}>\n${text}${dodBlock}\n</maia-goal>`;
};

/**
 * What the next turn of a live executor conversation carries of the Session's
 * goal. `delivered` is the revision that conversation last received. The
 * block is due on its first turn and on the first turn after the revision
 * moves, so every turn starts with the current goal in the conversation; a
 * change made while a turn runs reaches it as a steer. A cleared goal sends
 * one cleared block and then nothing; a Session that never had a goal sends
 * none.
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
        : goalBlock(record.goal),
    revision: record.revision,
  };
};
