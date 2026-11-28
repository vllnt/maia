import type { SessionDiffResult } from "@maiaos/sdk";

import type {
  ChangedFile,
  ChangesView,
  FileChange,
} from "../../preview-shell/dock";

/** What `session.diff` answers: the files with their counts and, unless `stat`, the unified patch. */
export type SessionDiff = SessionDiffResult;

type Hunk = ChangedFile["hunks"][number];

/** Git's C-style escapes in a quoted path, besides octal bytes such as `\303\251`. */
const ESCAPES: ReadonlyMap<string, string> = new Map([
  ["\\", "\\"],
  ["a", "\u0007"],
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["v", "\v"],
  ['"', '"'],
]);

/** An octal byte, another escape, or a run of plain text. */
const PIECE = /\\([0-7]{3})|\\(.)|([^\\]+)/gsu;

const encoder = new TextEncoder();

const bytesOf = (match: RegExpExecArray): readonly number[] => {
  const [, octal, escaped, plain] = match;
  if (octal !== undefined) return [Number.parseInt(octal, 8)];
  const text =
    escaped === undefined ? (plain ?? "") : (ESCAPES.get(escaped) ?? escaped);
  return [...encoder.encode(text)];
};

/** A path as Git prints it, unquoted: Git quotes a path that holds a quote, a control character or a non-ASCII byte. */
export const unquotedPath = (raw: string): string => {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) return raw;
  const bytes = [...raw.slice(1, -1).matchAll(PIECE)].flatMap(bytesOf);
  return new TextDecoder().decode(new Uint8Array(bytes));
};

/** `a/src/x.ts` → `src/x.ts`; `/dev/null` (an added or deleted side) → undefined. */
const sidePath = (raw: string): string | undefined => {
  const path = unquotedPath(raw.trim());
  if (path === "/dev/null") return undefined;
  return /^[ab]\//u.test(path) ? path.slice(2) : path;
};

/** The new path of `diff --git a/x b/y`, for a section with no `+++` line (a pure rename, a mode change, a binary file). */
const headerPath = (line: string): string | undefined => {
  const rest = line.slice("diff --git ".length);
  const quoted = rest.lastIndexOf(' "b/');
  if (quoted !== -1) return sidePath(rest.slice(quoted + 1));
  const split = rest.lastIndexOf(" b/");
  return split === -1 ? undefined : rest.slice(split + 3);
};

/** The path after one header line of a section: a rename or copy target, or the `+++` side; a deleted file keeps its old path. */
const pathAfter = (path: string | undefined, line: string) => {
  if (line.startsWith("rename to ") || line.startsWith("copy to "))
    return unquotedPath(line.slice(line.indexOf(" to ") + 4));
  if (line.startsWith("+++ ")) return sidePath(line.slice(4)) ?? path;
  return path;
};

/** A hunk line: `+`, `-` or a space then the text; `\ No newline at end of file` and the rest are not. */
const isHunkLine = (line: string) =>
  line.startsWith("+") || line.startsWith("-") || line.startsWith(" ");

/** The lines split before each line `starts` picks; lines before the first pick drop. */
const chunksOf = (
  lines: readonly string[],
  starts: (line: string) => boolean,
): readonly (readonly string[])[] =>
  lines.reduce<string[][]>((chunks, line) => {
    if (starts(line)) chunks.push([line]);
    else chunks.at(-1)?.push(line);
    return chunks;
  }, []);

/** One `diff --git` section: its path from the header lines, then its hunks. */
const sectionOf = ([header = "", ...body]: readonly string[]) => {
  const first = body.findIndex((line) => line.startsWith("@@"));
  const heading = first === -1 ? body : body.slice(0, first);
  const hunks = chunksOf(body, (line) => line.startsWith("@@")).map(
    ([title = "", ...lines]): Hunk => ({
      header: title,
      lines: lines.filter(isHunkLine),
    }),
  );
  return { hunks, path: heading.reduce(pathAfter, headerPath(header)) };
};

/**
 * The hunks of each file a unified patch changes, by the file's new path (its
 * old path for a deleted file). A patch cut at its size limit ends with the
 * last hunk it reached; the caller marks that file and the ones after it.
 */
export const hunksByPath = (
  patch: string,
): ReadonlyMap<string, readonly Hunk[]> =>
  new Map(
    chunksOf(patch.split("\n"), (line) => line.startsWith("diff --git "))
      .map(sectionOf)
      .flatMap(({ hunks, path }) =>
        path === undefined ? [] : [[path, hunks] as const],
      ),
  );

/** Git's marks as the panes draw them: a copy and a type change read as modified. */
const CHANGE: Readonly<
  Record<SessionDiff["files"][number]["status"], FileChange>
> = {
  added: "added",
  copied: "modified",
  deleted: "deleted",
  modified: "modified",
  renamed: "renamed",
  ["type_changed"]: "modified",
};

type ListedFile = SessionDiff["files"][number];

/** One listed file with its hunks; `cut` when the cut patch ended inside or before it. */
const changedFileOf = (
  file: ListedFile,
  hunks: readonly Hunk[],
  cut: boolean,
): ChangedFile => ({
  ...(cut ? { cut: true as const } : {}),
  ...(file.deletions === undefined ? {} : { deletions: file.deletions }),
  hunks,
  ...(file.insertions === undefined ? {} : { insertions: file.insertions }),
  path: file.path,
  ...(file.previousPath === undefined
    ? {}
    : { previousPath: file.previousPath }),
  status: CHANGE[file.status],
});

/**
 * The Changes pane's view of one `session.diff` answer: each listed file with
 * its hunks from the patch. When the Node cut the patch at 48 KiB, the pane
 * marks the last file the patch reached and every text file after it `cut`.
 */
export const changesOf = (diff: SessionDiff, base?: string): ChangesView => {
  const hunks = hunksByPath(diff.patch ?? "");
  const reached = diff.files.findLastIndex(({ path }) => hunks.has(path));
  const files = diff.files.map((file, index) =>
    changedFileOf(
      file,
      hunks.get(file.path) ?? [],
      diff.patchTruncated === true &&
        file.insertions !== undefined &&
        index >= reached,
    ),
  );
  return {
    ...(base === undefined ? {} : { base }),
    branch: diff.branch,
    deletions: diff.deletions,
    files,
    insertions: diff.insertions,
    ...(diff.totalFiles > files.length
      ? { unlisted: diff.totalFiles - files.length }
      : {}),
  };
};
