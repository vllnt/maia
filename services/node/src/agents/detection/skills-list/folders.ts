import { dirname, isAbsolute, join, relative, sep } from "node:path";

import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";

import { insideDirectory } from "../../../runtime/process/resource/index.js";

import type { Context } from "./collection.js";
import {
  type SkillFolder,
  type SkillsHarness,
  type SkillsReading,
  unavailable,
} from "./readings.js";

/** The protocol caps a harness at 8 folders, each path at 1 to 512 characters. */
const MAX_FOLDERS = 8;

export const MAX_PATH_LENGTH = 512;

const AGENT_HARNESS: ReadonlyMap<string, SkillsHarness> = new Map([
  ["Claude Code", EXECUTOR_IDS.claudeCode],
  ["Codex", EXECUTOR_IDS.codex],
]);

const AGENT_HARNESS_NAMES = [...AGENT_HARNESS.values()];

const entriesSchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      agents: Schema.Array(Schema.String),
      path: Schema.String,
    }),
  ),
);

type Entry = { readonly agents: readonly string[]; readonly path: string };

/**
 * A listed Skill becomes its parent folder, or nothing. The folder and the
 * Skill must both resolve, symlinks followed, to a place under the real home;
 * the folder appears relative to that real home.
 */
const folderOf = (context: Context, home: string, entry: Entry) =>
  Effect.gen(function* () {
    if (!isAbsolute(entry.path)) return [];
    const [skill, folder] = yield* Effect.all([
      context.fileSystem.realPath(entry.path),
      context.fileSystem.realPath(dirname(entry.path)),
    ]);
    if (!insideDirectory(home, skill) || !insideDirectory(home, folder))
      return [];
    const shown = join("~", relative(home, folder).split(sep).join("/"));
    if (shown.length > MAX_PATH_LENGTH) return [];
    return entry.agents.flatMap((agent) => {
      const harness = AGENT_HARNESS.get(agent);
      return harness === undefined
        ? []
        : [{ harness, path: shown } satisfies SkillFolder];
    });
  }).pipe(Effect.orElseSucceed((): readonly SkillFolder[] => []));

const unique = (folders: readonly SkillFolder[]): readonly SkillFolder[] => {
  const seen = new Set<string>();
  return folders.filter((folder) => {
    const key = `${folder.harness}\0${folder.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const foldersFrom = (
  context: Context,
  home: string,
  stdout: string,
): Effect.Effect<SkillsReading> =>
  Option.match(Schema.decodeUnknownOption(entriesSchema)(stdout), {
    onNone: () => Effect.succeed(unavailable("invalid_output")),
    onSome: (entries) =>
      Effect.forEach(entries, (entry) => folderOf(context, home, entry), {
        concurrency: 8,
      }).pipe(
        Effect.map((folders): SkillsReading => {
          const found = unique(folders.flat());
          return AGENT_HARNESS_NAMES.some(
            (harness) =>
              found.filter((folder) => folder.harness === harness).length >
              MAX_FOLDERS,
          )
            ? unavailable("output_too_large")
            : { folders: found, status: "ok" };
        }),
      ),
  });
