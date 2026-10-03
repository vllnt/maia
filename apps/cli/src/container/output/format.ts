import type {
  ContainerCreateConfirmResult,
  ContainerCreatePreviewResult,
  ContainerIndexListResult,
  ContainerListResult,
  ContainerRenameConfirmResult,
  ContainerRenamePreviewResult,
  ContainerShowResult,
} from "@maiaos/sdk";

import { formatRows } from "../../command-line/index.js";

export type ContainerResult =
  | ContainerCreateConfirmResult
  | ContainerCreatePreviewResult
  | ContainerIndexListResult
  | ContainerListResult
  | ContainerRenameConfirmResult
  | ContainerRenamePreviewResult
  | ContainerShowResult;

export type CliContainerResult = {
  readonly command: ContainerResult["method"];
  readonly result: ContainerResult;
};

export const isContainerResult = (result: {
  readonly command: string;
}): result is CliContainerResult => result.command.startsWith("container.");

const cell = (value: string) =>
  // eslint-disable-next-line no-control-regex -- Human labels cannot emit terminal control bytes.
  value.replaceAll(/[\u0000-\u001F\u007F-\u009F]/gu, " ");

const projectCount = (count: number) =>
  `${String(count)} ${count === 1 ? "Project" : "Projects"}`;

/** One line per container, then one indented line per Project of it the page holds. */
const formatIndex = (result: ContainerIndexListResult): string =>
  result.items.length === 0
    ? "No containers.\n"
    : result.items
        .map(
          (item) =>
            `${item.container.id}\t${cell(item.container.name)}\t${projectCount(item.projectCount)}\n${item.projects
              .map(
                (project) =>
                  `\t${project.id}\t${cell(project.name)}${project.path === undefined ? "" : `\t${cell(project.path)}`}\n`,
              )
              .join("")}`,
        )
        .join("");

export const formatContainerResult = ({
  result,
}: CliContainerResult): string => {
  switch (result.method) {
    case "container.list":
      return formatRows(
        result.items,
        (item) => `${item.id}\t${cell(item.name)}\t${item.revision}`,
        { empty: "No containers.", headers: ["CONTAINER", "NAME", "REVISION"] },
      );
    case "container.show":
      return `${result.container.id}\t${cell(result.container.name)}\t${result.container.revision}\n${result.projects.map((item) => `${item.id}\t${cell(item.name)}\t${item.revision}\n`).join("")}`;
    case "container.index.list":
      return formatIndex(result);
    case "container.create.preview":
    case "container.rename.preview":
      return `${result.containerId}\t${cell(result.name)}\t${result.expiresAt}\n`;
    case "container.create.confirm":
    case "container.rename.confirm":
      return `${result.container.id}\t${cell(result.container.name)}\t${result.container.revision}\t${result.receipt.receiptId}\t${result.delivery}\n`;
  }
};
