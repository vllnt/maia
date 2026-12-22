import type { NodeUpdateShowResult } from "@maiaos/sdk";

/** One Node the updater maintains, as `node.update.show` lists it. */
export type UpdaterNode = NodeUpdateShowResult["nodes"][number];

/**
 * What the page knows of one Node: the updater's record beside whether
 * updates stay paused and why, or `unknown` with the reason when no single
 * record fits the Node or the updater's state fails to load. The protocol
 * gives these two variants to a Node of a fleet listing.
 */
export type UpdaterRecord =
  | (UpdaterNode & {
      readonly paused: boolean;
      readonly pauseReason?: string;
      readonly state: "recorded";
    })
  | { readonly reason: string; readonly state: "unknown" };

export type RecordedNode = Extract<UpdaterRecord, { state: "recorded" }>;

/** The records of a `node.update.show` answer: each Node's record with the updater's one pause flag. */
export const recordsOf = ({
  nodes,
  paused,
  reason,
}: NodeUpdateShowResult): readonly RecordedNode[] =>
  nodes.map((node) => ({
    ...node,
    paused,
    ...(reason === undefined ? {} : { pauseReason: reason }),
    state: "recorded" as const,
  }));

/**
 * The version the sidebar shows for the connected Node. The updater matches a
 * record to a Node by transport, install root and profile, and the answer
 * carries none of the three, so a name proves nothing. The one record of an
 * updater that lists a single Node stands for it; with more records the
 * sidebar shows no version.
 */
export const currentVersion = (
  nodes: readonly UpdaterNode[],
): string | undefined => {
  const [single] = nodes;
  return nodes.length === 1 ? single?.version : undefined;
};
