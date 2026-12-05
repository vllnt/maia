import { dirname, join } from "node:path";

import { SESSION_COMMAND_NAME_PATTERN } from "@maiaos/protocol";
import { Effect, type FileSystem, Option } from "effect";

import { readRepositoryFile, realRootOf } from "./files.js";

/** Where a repository keeps its Claude Code commands, one Markdown file each. */
const commandsFolder = (root: string): string =>
  join(root, ".claude", "commands");

const FRONTMATTER = /^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/u;

/**
 * The prompt of the repository's command `name`: its file's text without
 * its frontmatter, so `allowed-tools` and the like grant nothing. None for
 * a command the repository does not hold as a regular file, or as a link
 * to another command file of the same folder.
 */
export const readRepositoryCommand = (
  files: FileSystem.FileSystem,
  root: string,
  name: string,
): Effect.Effect<Option.Option<string>> =>
  SESSION_COMMAND_NAME_PATTERN.test(name)
    ? realRootOf(files, root).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(Option.none()),
            onSome: (realRoot) =>
              readRepositoryFile(
                files,
                (real) =>
                  dirname(real) === commandsFolder(realRoot) &&
                  real.endsWith(".md"),
                join(commandsFolder(root), `${name}.md`),
              ),
          }),
        ),
        Effect.map(
          Option.map(({ bytes }) =>
            new TextDecoder().decode(bytes).replace(FRONTMATTER, "").trim(),
          ),
        ),
        Effect.withSpan("RepositoryFiles.readCommand"),
      )
    : Effect.succeed(Option.none());

/**
 * The message a repository command sends: its prompt with `$ARGUMENTS` in
 * place of the arguments, or the arguments after it on their own line when
 * it names none, as Claude Code does. The Node runs none of the prompt's
 * shell lines.
 */
export const repositoryCommandText = (
  prompt: string,
  arguments_?: string,
): string => {
  if (prompt.includes("$ARGUMENTS"))
    return prompt.replaceAll("$ARGUMENTS", arguments_ ?? "");
  return arguments_ === undefined
    ? prompt
    : `${prompt}\n\nARGUMENTS: ${arguments_}`;
};

/**
 * The names of the repository's own commands: each `.claude/commands/<name>.md`
 * at the root whose name a Session command may take and whose prompt the
 * Node can read, in name order.
 */
export const listRepositoryCommands = Effect.fn("RepositoryFiles.listCommands")(
  function* (files: FileSystem.FileSystem, root: string) {
    const entries = yield* files
      .readDirectory(commandsFolder(root))
      .pipe(Effect.orElseSucceed((): readonly string[] => []));
    const names = entries
      .filter((entry) => entry.endsWith(".md"))
      .map((entry) => entry.slice(0, -".md".length))
      .filter((name) => SESSION_COMMAND_NAME_PATTERN.test(name));
    const readable = yield* Effect.filter(names, (name) =>
      readRepositoryCommand(files, root, name).pipe(Effect.map(Option.isSome)),
    );
    return readable.toSorted();
  },
);
