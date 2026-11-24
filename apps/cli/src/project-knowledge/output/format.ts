import type {
  ProjectKnowledgeAddCommitResult,
  ProjectKnowledgeAddPreviewResult,
  ProjectKnowledgeListResult,
  ProjectKnowledgeRemoveConfirmResult,
  ProjectKnowledgeRemovePreviewResult,
} from "@maiaos/sdk";

export type ProjectKnowledgeResult =
  | ProjectKnowledgeAddCommitResult
  | ProjectKnowledgeAddPreviewResult
  | ProjectKnowledgeListResult
  | ProjectKnowledgeRemoveConfirmResult
  | ProjectKnowledgeRemovePreviewResult;

/** JSON output is the lossless SDK result; text is one summary line, then one line per file. */
export type CliProjectKnowledgeResult = {
  readonly command: ProjectKnowledgeResult["method"];
  readonly result: ProjectKnowledgeResult;
};

const line = (cells: readonly string[]): string => `${cells.join("\t")}\n`;

const totals = (result: {
  readonly fileCount: number;
  readonly totalBytes: number;
}): readonly string[] => [
  `files=${String(result.fileCount)}`,
  `bytes=${String(result.totalBytes)}`,
];

const listLines = (result: ProjectKnowledgeListResult): string =>
  [
    line([
      result.projectId,
      `revision=${result.revision}`,
      ...totals(result),
      `inContext=${result.inContext ? "yes" : "no"}`,
    ]),
    ...result.files.map((file) =>
      line([file.path, String(file.bytes), file.sha256, file.updatedAt]),
    ),
  ].join("");

/**
 * The files an add would store, with what the set holds after it. Human text
 * never carries the preview proof; `--json` does, for confirmation.
 */
const addPreviewLines = (result: ProjectKnowledgeAddPreviewResult): string =>
  [
    line([
      result.projectId,
      "add",
      `revision=${result.expectedRevision}`,
      `replaces=${String(result.replaced)}`,
      `after:${totals(result).join(",")}`,
      `command=${result.commandId}`,
      `expires=${result.validUntil}`,
    ]),
    ...result.files.map((file) =>
      line([file.path, String(file.bytes), file.sha256]),
    ),
  ].join("");

const removePreviewLines = (
  result: ProjectKnowledgeRemovePreviewResult,
): string =>
  [
    line([
      result.projectId,
      "remove",
      `revision=${result.expectedRevision}`,
      `after:${totals(result).join(",")}`,
      `command=${result.commandId}`,
      `expires=${result.validUntil}`,
    ]),
    ...result.paths.map((path) => line([path])),
  ].join("");

const landed = (
  result: ProjectKnowledgeAddCommitResult | ProjectKnowledgeRemoveConfirmResult,
  counts: readonly string[],
): string =>
  line([
    result.projectId,
    ...counts,
    `revision=${result.revision}`,
    ...totals(result),
    result.receipt.receiptId,
    result.delivery,
  ]);

const formatLines = (result: ProjectKnowledgeResult): string => {
  switch (result.method) {
    case "project.knowledge.list":
      return listLines(result);
    case "project.knowledge.add.preview":
      return addPreviewLines(result);
    case "project.knowledge.add.commit":
      return landed(result, [
        `added=${String(result.added)}`,
        `replaced=${String(result.replaced)}`,
      ]);
    case "project.knowledge.remove.preview":
      return removePreviewLines(result);
    case "project.knowledge.remove.confirm":
      return landed(result, [`removed=${String(result.removed)}`]);
  }
};

export const formatProjectKnowledgeResult = ({
  result,
}: CliProjectKnowledgeResult): string => formatLines(result);
