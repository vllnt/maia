import type { StorageVerdict } from "../../storage/schema/index.js";

import type { NodeStateCheckResult } from "./state-check.js";

const VERDICT_MEANING = {
  absent: "no database yet; this build creates one on first start",
  diverged:
    "its migration history differs from this build's; run the build that wrote it",
  migrates: "readable after a migration, which this build applies on start",
  newer: "newer than this build; run a build that supports it",
  readable: "its schema and migration history match this build",
  unreadable:
    "not readable now: not a Maia database, or a schema tag that disagrees; start refuses it",
} as const satisfies Record<StorageVerdict, string>;

export const formatStateCheck = (result: NodeStateCheckResult): string => {
  const lines = result.profiles.map(({ database, profile }) => {
    const found =
      database.schemaVersion === undefined
        ? ""
        : ` (schema ${String(database.schemaVersion)})`;
    return `${profile}: ${database.verdict}${found}, ${VERDICT_MEANING[database.verdict]}`;
  });
  return `Maia Node ${result.version} reads schema ${String(result.reads.schemaVersion)}.\n${lines.join("\n")}\n`;
};
