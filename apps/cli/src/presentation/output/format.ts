import type {
  PresentationCatalogResult,
  PresentationDirectoryResult,
} from "@maiaos/sdk";

export type PresentationResult =
  PresentationCatalogResult | PresentationDirectoryResult;
export type CliPresentationResult = {
  readonly command: PresentationResult["method"];
  readonly result: PresentationResult;
};
export const isPresentationResult = (result: {
  readonly command: string;
}): result is CliPresentationResult =>
  result.command === "presentation.catalog.show" ||
  result.command === "presentation.workspace-directory.show";

const cell = (value: string) =>
  JSON.stringify(value).replaceAll(/\p{Control}/gu, " ");

export const formatPresentationResult = ({
  result,
}: CliPresentationResult): string =>
  result.method === "presentation.catalog.show"
    ? `${result.catalogVersion}\t${result.catalogDigest}\toperator-local\n`
    : `Workspace directory (operator-local)\n${result.resources.items
        .map((item) => `${item.id}\t${cell(item.name)}\t${item.revision}\n`)
        .join(
          "",
        )}${result.resources.nextCursor === undefined ? "" : `Next: ${cell(result.resources.nextCursor)}\n`}`;
