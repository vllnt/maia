import type {
  PresentationCatalogResult,
  PresentationDirectoryResult,
  PresentationProjectListResult,
  PresentationSessionListResult,
} from "@maiaos/sdk";

export type PresentationResult =
  | PresentationCatalogResult
  | PresentationDirectoryResult
  | PresentationProjectListResult
  | PresentationSessionListResult;
export type CliPresentationResult = {
  readonly command: PresentationResult["method"];
  readonly result: PresentationResult;
};
export const isPresentationResult = (result: {
  readonly command: string;
}): result is CliPresentationResult =>
  result.command === "presentation.catalog.show" ||
  result.command === "presentation.workspace-directory.show" ||
  result.command === "presentation.project-list.show" ||
  result.command === "presentation.session-list.show";

const cell = (value: string) =>
  JSON.stringify(value).replaceAll(/\p{Control}/gu, " ");
const page = (
  result: Exclude<PresentationResult, PresentationCatalogResult>,
) => {
  if (result.method === "presentation.session-list.show")
    return {
      heading: "Sessions",
      rows: result.resources.items
        .map((item) => `${item.id}\t${item.state}\t${item.revision}\n`)
        .join(""),
    };
  const items =
    result.method === "presentation.project-list.show"
      ? result.resources.projects
      : result.resources.items;
  return {
    heading:
      result.method === "presentation.project-list.show"
        ? "Projects"
        : "Workspace directory",
    rows: items
      .map((item) => `${item.id}\t${cell(item.name)}\t${item.revision}\n`)
      .join(""),
  };
};
export const formatPresentationResult = ({
  result,
}: CliPresentationResult): string => {
  if (result.method === "presentation.catalog.show")
    return `${result.catalogVersion}\t${result.catalogDigest}\toperator-local\n`;
  const { heading, rows } = page(result);
  return `${heading} (operator-local)\n${rows}${result.resources.nextCursor === undefined ? "" : `Next: ${cell(result.resources.nextCursor)}\n`}`;
};
