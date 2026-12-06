import { join } from "node:path";

import { Effect, FileSystem } from "effect";

import { makeSkillsSync, type SkillsSyncInput } from "./application.js";
import { maiaSkillFoldersOf } from "./maia-skills.js";

/**
 * Each Workspace syncs its skills under the Node's own state folder; the
 * Node's environment names the harnesses' user skills folders.
 */
export const acquireSkillsSync = (
  database: SkillsSyncInput["database"],
  stateDirectory: string,
  environment: Readonly<Record<string, string | undefined>>,
) =>
  Effect.gen(function* () {
    return yield* makeSkillsSync({
      database,
      fileSystem: yield* FileSystem.FileSystem,
      maiaSkillFolders: maiaSkillFoldersOf(environment),
      root: join(stateDirectory, "skills-sync"),
    });
  });
