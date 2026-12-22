import type { ScreenEntry } from "../../../screens/index.js";

import { SkillsScreen } from "./skills.js";

/** The Skills screen: a Workspace's pinned set, its drift on this Node, and a rollback. */
export const screens: readonly ScreenEntry[] = [
  { id: "skills", label: "Skills", screen: SkillsScreen },
];
