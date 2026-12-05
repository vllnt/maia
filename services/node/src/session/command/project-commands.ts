import { isAbsolute, join, relative } from "node:path";

import {
  isControlCharacter,
  MAX_SESSION_COMMAND_DESCRIPTION_LENGTH,
  MAX_SESSION_COMMANDS,
  SESSION_COMMAND_NAME_PATTERN,
  type SessionCommand,
} from "@maiaos/protocol";
import { Effect, FileSystem, Option } from "effect";

type CustomCommand = Extract<SessionCommand, { readonly class: "custom" }>;

/** The real paths of the Session's working directory and of its command folder inside it. */
type Folder = { readonly base: string; readonly folder: string };

/** The most of a command file the Node reads for its front matter. */
const MAX_READ_BYTES = 16_384;

/** How long one file may take to read; a slower one, such as a pipe, lists nothing. */
const READ_DEADLINE = "2 seconds";

const MARKDOWN = ".md";

const decoder = new TextDecoder();

/** Whether `path` is `root` or lies inside it. */
const isInside = (root: string, path: string): boolean => {
  const step = relative(root, path);
  return step === "" || (!step.startsWith("..") && !isAbsolute(step));
};

/**
 * The `description:` of a file's front matter, as one plain line:
 * surrounding quotes removed, no YAML folding, escapes or comments. Each
 * character the protocol refuses in text becomes a space, and the result is
 * cut to the protocol's bound without splitting a character; absent when
 * the file has none.
 */
export const commandDescription = (text: string): string | undefined => {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text)?.[1];
  const value = front
    ?.split(/\r?\n/u)
    .map((line) => /^description:[ \t]*([^\r\n]*)$/u.exec(line)?.[1])
    .find((found) => found !== undefined)
    ?.trim()
    .replace(/^(["'])(.*)\1$/u, "$2");
  const clean = Array.from(value ?? "", (character) =>
    isControlCharacter(character) ? " " : character,
  )
    .join("")
    .trim()
    .slice(0, MAX_SESSION_COMMAND_DESCRIPTION_LENGTH)
    .replace(/[\uD800-\uDBFF]$/u, "")
    .trim();
  return clean === "" ? undefined : clean;
};

/** The first bytes of a file, as text. */
const readHead = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.scoped(
    Effect.flatMap(fileSystem.open(path), (file) =>
      file.readAlloc(MAX_READ_BYTES),
    ),
  ).pipe(
    Effect.map((bytes) =>
      Option.match(bytes, {
        onNone: () => "",
        onSome: (head) => decoder.decode(head),
      }),
    ),
  );

/**
 * The command a file names, with its description. A file whose real path
 * leaves the working directory, a folder, and a file the Node cannot read
 * in time hold none.
 */
const commandOf = (
  fileSystem: FileSystem.FileSystem,
  { base, folder }: Folder,
  name: string,
): Effect.Effect<readonly CustomCommand[]> =>
  Effect.gen(function* () {
    const path = yield* fileSystem.realPath(join(folder, `${name}${MARKDOWN}`));
    if (!isInside(base, path)) return [];
    if ((yield* fileSystem.stat(path)).type !== "File") return [];
    const description = commandDescription(yield* readHead(fileSystem, path));
    const command: CustomCommand = {
      class: "custom",
      ...(description === undefined ? {} : { description }),
      name,
    };
    return [command];
  }).pipe(
    Effect.timeoutOption(READ_DEADLINE),
    Effect.map(Option.getOrElse((): readonly CustomCommand[] => [])),
    Effect.orElseSucceed(() => []),
  );

/** The command names of a folder's entries, sorted, without the executor's own, at most `room`. */
const commandNames = (
  entries: readonly string[],
  declared: ReadonlySet<string>,
  room: number,
): readonly string[] =>
  entries
    .filter((entry) => entry.endsWith(MARKDOWN))
    .map((entry) => entry.slice(0, -MARKDOWN.length))
    .filter(
      (name) => SESSION_COMMAND_NAME_PATTERN.test(name) && !declared.has(name),
    )
    .toSorted()
    .slice(0, room);

/** The real working directory and command folder; none when the folder leaves the working directory. */
const folderOf = (
  fileSystem: FileSystem.FileSystem,
  workingDirectory: string,
  folder: string,
) =>
  Effect.gen(function* () {
    const base = yield* fileSystem.realPath(workingDirectory);
    const real = yield* fileSystem.realPath(join(base, folder));
    return isInside(base, real)
      ? Option.some<Folder>({ base, folder: real })
      : Option.none<Folder>();
  });

/**
 * The Project's own commands: each Markdown file directly in `folder`
 * (relative to the Session's working directory) whose name is a command
 * name, with its front matter's description, sorted by name and bounded.
 * A name the executor declares natively stays the native command. A folder
 * that is missing, unreadable or outside the working directory holds none,
 * and so does a file whose real path leaves it.
 */
export const readProjectCommands = Effect.fn("SessionCommand.projectCommands")(
  function* (
    workingDirectory: string,
    folder: string,
    declared: ReadonlySet<string>,
  ) {
    const fileSystem = yield* FileSystem.FileSystem;
    const found = yield* Effect.gen(function* () {
      const real = yield* folderOf(fileSystem, workingDirectory, folder);
      if (Option.isNone(real)) return [];
      const names = commandNames(
        yield* fileSystem.readDirectory(real.value.folder),
        declared,
        MAX_SESSION_COMMANDS - declared.size,
      );
      return yield* Effect.forEach(names, (name) =>
        commandOf(fileSystem, real.value, name),
      );
    }).pipe(
      Effect.orElseSucceed((): readonly (readonly CustomCommand[])[] => []),
    );
    return found.flat();
  },
);
