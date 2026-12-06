import { join } from "node:path";

import { Effect, FileSystem } from "effect";

import { makeSkillsSync, type SkillsSyncInput } from "./application.js";
import type { MaiaSkillFolders } from "./maia-skills.js";

/** Each Workspace syncs its skills under the Node's own state folder. */
export const acquireSkillsSync = (
  database: SkillsSyncInput["database"],
  stateDirectory: string,
  maiaSkillFolders: MaiaSkillFolders | undefined,
) =>
  Effect.gen(function* () {
    return yield* makeSkillsSync({
      database,
      fileSystem: yield* FileSystem.FileSystem,
      ...(maiaSkillFolders === undefined ? {} : { maiaSkillFolders }),
      root: join(stateDirectory, "skills-sync"),
    });
  });
