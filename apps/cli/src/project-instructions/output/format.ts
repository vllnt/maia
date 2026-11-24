import type {
  ProjectInstructions,
  ProjectInstructionsChangeConfirmResult,
  ProjectInstructionsChangePreviewResult,
  ProjectInstructionsShowResult,
} from "@maiaos/sdk";

import { block, fields, tab } from "../../command-line/emit/index.js";

export type ProjectInstructionsResult =
  | ProjectInstructionsChangeConfirmResult
  | ProjectInstructionsChangePreviewResult
  | ProjectInstructionsShowResult;

/** JSON output is the lossless SDK result; text is one line per change, and the instructions' own text for a read. */
export type CliProjectInstructionsResult = {
  readonly command: ProjectInstructionsResult["method"];
  readonly result: ProjectInstructionsResult;
};

const CLEARED = "The instructions are cleared.\n";

const withEndingLine = (text: string): string =>
  text.endsWith("\n") ? text : `${text}\n`;

/**
 * Instructions as a person reads them: their record, then their text, whose
 * control characters give way to a replacement mark so it never moves the
 * cursor or writes a line of its own.
 */
const formatInstructions = ({
  digest,
  revision,
  text,
  updatedAt,
}: ProjectInstructions): string =>
  `${fields([
    ["Revision", revision],
    ["Digest", digest],
    ["Updated", updatedAt],
  ])}\n${text === "" ? CLEARED : withEndingLine(block(text))}`;

/** What a person reads before confirming: the change and its revision, then the text it sets. */
const formatPreview = ({
  commandId,
  expectedRevision,
  projectId,
  text,
  validUntil,
}: ProjectInstructionsChangePreviewResult): string =>
  `${tab([projectId, `expected revision ${expectedRevision}`, `command=${commandId}`, `valid until ${validUntil}`])}\n${
    text === "" ? "Clears the instructions.\n" : withEndingLine(block(text))
  }`;

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatProjectInstructionsResult = ({
  result,
}: CliProjectInstructionsResult): string => {
  switch (result.method) {
    case "project.instructions.show":
      return result.instructions === null
        ? "No instructions.\n"
        : formatInstructions(result.instructions);
    case "project.instructions.change.preview":
      return formatPreview(result);
    case "project.instructions.change.confirm":
      return `${tab([result.projectId, `revision ${result.revision}`, result.digest, result.receipt.receiptId, result.delivery])}\n`;
  }
};
