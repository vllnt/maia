import { join } from "node:path";

import { Effect, FileSystem } from "effect";

import { makeSkillsSync, type SkillsSyncInput } from "./application.js";
import { maiaSkillFoldersOf } from "./maia-skills.js";

/**
 * Each Workspace syncs its skills under the Node's own state folder; the
 * harnesses' user skills folders come from the Node's environment.
 */
export const acquireSkillsSync = (
  database: SkillsSyncInput["database"],
  stateDirectory: string,
  environment: Readonly<Record<string, string | undefined>>,
) =>
  Effect.gen(function* () {
    const maiaSkillFolders = maiaSkillFoldersOf(environment);
    return yield* makeSkillsSync({
      database,
      fileSystem: yield* FileSystem.FileSystem,
      ...(maiaSkillFolders === undefined ? {} : { maiaSkillFolders }),
      root: join(stateDirectory, "skills-sync"),
    });
  });
