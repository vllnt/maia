import type {
  ProjectCreateConfirmResult,
  ProjectCreatePreviewResult,
  ProjectRenameConfirmResult,
  ProjectRenamePreviewResult,
} from "@maiaos/sdk";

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

const cell = (value: string) =>
  // eslint-disable-next-line no-control-regex -- Human labels cannot emit terminal control bytes.
  value.replaceAll(/[\u0000-\u001F\u007F-\u009F]/gu, " ");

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
