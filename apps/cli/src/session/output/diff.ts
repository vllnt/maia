import type { SessionDiffResult } from "@maiaos/sdk";

/** Control characters other than tab and line feed never reach the terminal. */
const isUnsafeControl = (character: string): boolean => {
  const point = character.codePointAt(0) ?? 0;
  return (
    (point <= 31 && point !== 9 && point !== 10) ||
    (point >= 127 && point <= 159) ||
    point === 8232 ||
    point === 8233
  );
};

const safeText = (value: string): string =>
  Array.from(value, (character) =>
    isUnsafeControl(character) ? "�" : character,
  ).join("");

const counts = (file: SessionDiffResult["files"][number]): string =>
  file.insertions === undefined || file.deletions === undefined
    ? "binary"
    : `+${String(file.insertions)}\t-${String(file.deletions)}`;

const fileLine = (file: SessionDiffResult["files"][number]): string =>
  [
    file.status,
    counts(file),
    safeText(
      file.previousPath === undefined
        ? file.path
        : `${file.previousPath} -> ${file.path}`,
    ),
  ].join("\t");

/**
 * One line per changed file, a total line, then the patch unless `--stat`;
 * the result says when it lists or shows part of the change and not all.
 */
export const formatSessionDiff = (result: SessionDiffResult): string => {
  const omitted = result.totalFiles - result.files.length;
  const lines = [
    ...result.files.map(fileLine),
    `total\t+${String(result.insertions)}\t-${String(result.deletions)}\t${String(result.totalFiles)} files${omitted > 0 ? ` (${String(omitted)} not listed)` : ""}`,
  ];
  const patch =
    result.patch === undefined
      ? ""
      : `${safeText(result.patch)}${result.patchTruncated === true ? "[patch truncated]\n" : ""}`;
  return `${lines.join("\n")}\n${patch}`;
};
