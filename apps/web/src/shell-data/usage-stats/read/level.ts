import type { StatsGap } from "../../../preview-shell/stats";

import type { UsageSession } from "./read";
import type { Names } from "./view";

/** The name a set's panel gives its level: `This Project has …`. */
export type SetLevel = "Agent" | "Project" | "Workspace";

/**
 * What a usage view reads for a level: one Session, a set of Sessions the
 * page can read one by one, or the reason it shows no figures.
 */
export type LevelUsage =
  | { readonly gap: StatsGap; readonly kind: "missing" }
  | { readonly kind: "session"; readonly session: UsageSession }
  | {
      readonly kind: "set";
      readonly level: SetLevel;
      readonly names: Names;
      readonly sessions: readonly UsageSession[];
    };

/** A key that changes when a set's Sessions or their executors change, and not otherwise. */
export const setKeyOf = (sessions: readonly UsageSession[]): string =>
  JSON.stringify(
    sessions.map(({ executor, id, projectId }) => [
      id,
      projectId,
      executor?.connectionId,
      executor?.kind,
      executor?.model,
    ]),
  );
