import type {
  ProjectCreateConfirmResult,
  ProjectCreatePreviewResult,
  ProjectRenameConfirmResult,
  ProjectRenamePreviewResult,
} from "@maiaos/sdk";

import { cell } from "../../command-line/index.js";

export type ProjectMetadataResult =
  | ProjectCreateConfirmResult
  | ProjectCreatePreviewResult
  | ProjectRenameConfirmResult
  | ProjectRenamePreviewResult;

export type CliProjectMetadataResult = {
  readonly command: ProjectMetadataResult["method"];
  readonly result: ProjectMetadataResult;
};

export const isProjectMetadataResult = (result: {
  readonly command: string;
}): result is CliProjectMetadataResult =>
  result.command === "project.create.preview" ||
  result.command === "project.create.confirm" ||
  result.command === "project.rename.preview" ||
  result.command === "project.rename.confirm";

export const formatProjectMetadataResult = ({
  result,
}: CliProjectMetadataResult): string => {
  switch (result.method) {
    case "project.create.preview":
      return `${result.containerId}\t${result.expectedContainerRevision}\t${result.projectId}\t${cell(result.name)}\t${result.expiresAt}\n`;
    case "project.rename.preview":
      return `${result.containerId}\t${result.projectId}\t${result.expectedRevision}\t${cell(result.name)}\t${result.expiresAt}\n`;
    case "project.create.confirm":
    case "project.rename.confirm":
      return `${result.project.id}\t${cell(result.project.name)}\t${result.project.revision}\t${result.receipt.receiptId}\t${result.delivery}\n`;
  }
};
