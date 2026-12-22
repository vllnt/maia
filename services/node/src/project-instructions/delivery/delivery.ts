import type { ProjectInstructions } from "@maiaos/protocol";

/** The block a turn leads with and the instructions revision it carries. */
export type ProjectInstructionsDelivery = {
  readonly block: string;
  readonly revision: string;
};

/**
 * What a launch carries of its Project's instructions: the labelled text for
 * the executor's system or developer instructions, no text once the Project
 * cleared them, and the revision that text stands for.
 */
export type ProjectInstructionsLaunch = {
  readonly block?: string;
  readonly revision: string;
};

/**
 * The labelled block of a record, the one form a launch and a turn both use. A
 * Project id holds no quote or angle bracket, so it sits in the attribute
 * verbatim.
 */
const labelled = (record: ProjectInstructions): string => {
  const open = `<maia-project-instructions project="${record.projectId}" revision="${record.revision}"`;
  return record.text === ""
    ? `${open} cleared="true"></maia-project-instructions>`
    : `${open}>\n${record.text}\n</maia-project-instructions>`;
};

/**
 * What a launch carries of the instructions a Session's Project holds when it
 * opens, or nothing for a Project that never had any. A launch that carries
 * the block counts that revision as received, so the first turn does not
 * repeat it.
 */
export const projectInstructionsLaunchFor = (
  record?: ProjectInstructions,
): ProjectInstructionsLaunch | undefined => {
  if (record === undefined) return undefined;
  return record.text === ""
    ? { revision: record.revision }
    : { block: labelled(record), revision: record.revision };
};

/**
 * What the next turn of a live executor conversation carries of its Project's
 * instructions. `delivered` is the revision that conversation last received,
 * from its launch or an earlier turn. The block is due when the revision
 * differs; cleared instructions send one cleared block and then nothing; a
 * Project that never had instructions sends none.
 */
export const projectInstructionsDeliveryFor = (
  record?: ProjectInstructions,
  delivered?: string,
): ProjectInstructionsDelivery | undefined =>
  record === undefined || record.revision === delivered
    ? undefined
    : { block: labelled(record), revision: record.revision };
