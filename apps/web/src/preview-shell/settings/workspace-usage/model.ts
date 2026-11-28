import type { Principal } from "../../people";

/** What the usage page groups by. */
export type Dimension = "agent" | "model" | "person" | "project";

/** Whether the page reads the money or the work: Cost shows credits, Activity shows Sessions. */
export type Measure = "activity" | "cost";

export type UsageRange = "7d" | "30d" | "month";

/** One line of a breakdown. The figures cover the last 30 days. */
export type UsageRow = {
  readonly credits: number;
  readonly id: string;
  readonly lastActiveAt: string;
  readonly name: string;
  /** Set for a person or an Agent, so the row shows the same face as the roster. */
  readonly principal?: Principal;
  readonly sessions: number;
  /** Thousands of tokens. */
  readonly tokens: number;
};

/**
 * The sample Workspace's use over 30 days. No Node source yet: the Node meters
 * Provider use per Session and does not group it by person, Agent, Project or
 * model yet (runtime ask R-MP1). A credit is an invented unit, not money.
 */
export type UsageData = {
  /** One figure per day, oldest first, ending on the sample day. */
  readonly daily: {
    readonly credits: readonly number[];
    readonly sessions: readonly number[];
  };
  readonly limit: {
    readonly credits: number;
    readonly resetsAt: string;
    /** The share of the limit that sends owners a warning. */
    readonly warnAt: number;
  };
  readonly rows: Readonly<Record<Dimension, readonly UsageRow[]>>;
};
