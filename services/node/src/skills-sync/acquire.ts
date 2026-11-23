import { join } from "node:path";

import { Effect, FileSystem } from "effect";

import { makeSkillsSync, type SkillsSyncInput } from "./application.js";

/** Each Workspace syncs its skills under the Node's own state folder. */
export const acquireSkillsSync = (
  database: SkillsSyncInput["database"],
  stateDirectory: string,
) =>
  Effect.gen(function* () {
    return yield* makeSkillsSync({
      database,
      fileSystem: yield* FileSystem.FileSystem,
      root: join(stateDirectory, "skills-sync"),
    });
  });
