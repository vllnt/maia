/** The record surfaces the records views serve. */
export type RecordsSurface = "agents" | "interactions" | "routines";

/** What a surface needs from the Node, to show where its data is unavailable. */
export type RuntimeRequest = {
  /** The Node operations that serve the surface: its list, then its show. */
  readonly operations: readonly [string, string];
  /** The issue references the caller tracks the request under. */
  readonly references: readonly string[];
  readonly surface: RecordsSurface;
  /** One sentence naming the operations and the references. */
  readonly text: string;
};

const OPERATIONS: Readonly<Record<RecordsSurface, readonly [string, string]>> =
  {
    agents: ["agents.list", "agents.show"],
    interactions: ["interaction.list", "interaction.show"],
    routines: ["routine.list", "routine.show"],
  };

/**
 * Names the runtime request behind a surface whose view is `unavailable`. The
 * caller passes the issue references it tracks the request under, so the core
 * holds no issue numbers.
 */
export const runtimeRequest = (
  surface: RecordsSurface,
  references: readonly string[] = [],
): RuntimeRequest => {
  const operations = OPERATIONS[surface];
  const needs = `The Node must serve ${operations[0]} and ${operations[1]}.`;
  return {
    operations,
    references,
    surface,
    text:
      references.length === 0
        ? needs
        : `${needs} Tracked in ${references.join(", ")}.`,
  };
};
