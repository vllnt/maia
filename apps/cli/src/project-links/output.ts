import type {
  ProjectLinkRecord,
  ProjectLinksChangeConfirmResult,
  ProjectLinksChangePreviewResult,
  ProjectLinksListResult,
  ProjectLinkTarget,
} from "@maiaos/sdk";

import { cell, formatRows, tab } from "../command-line/emit/index.js";

export type ProjectLinksResult =
  | ProjectLinksChangeConfirmResult
  | ProjectLinksChangePreviewResult
  | ProjectLinksListResult;

/** JSON output is the lossless SDK result; text is one line per row. */
export type CliProjectLinksResult = {
  readonly command: ProjectLinksResult["method"];
  readonly result: ProjectLinksResult;
};

const targetText = (target: ProjectLinkTarget): string =>
  target.kind === "repo"
    ? cell(`${target.host}/${target.repository}`)
    : cell(target.path);

const linkLine = (link: ProjectLinkRecord): string =>
  tab([
    link.linkId,
    link.revision,
    link.target.kind,
    targetText(link.target),
    link.target.kind === "folder" ? cell(link.target.label ?? "") : "",
  ]);

/** Everything a confirmation rests on: the change, the link it names and the window. */
const previewLines = (result: ProjectLinksChangePreviewResult): string => {
  const { change, commandId, current, expiresAt, projectId } = result;
  const target = change.kind === "link" ? change.target : current?.target;
  return `${[
    tab([
      change.kind,
      projectId,
      `command=${commandId}`,
      `expires=${expiresAt}`,
    ]),
    ...(target === undefined ? [] : [`${target.kind}=${targetText(target)}`]),
    ...(change.kind === "unlink"
      ? [`link=${change.linkId}`, `revision=${change.expectedRevision}`]
      : []),
  ].join("\n")}\n`;
};

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatProjectLinksResult = ({
  result,
}: CliProjectLinksResult): string => {
  switch (result.method) {
    case "project.links.list":
      return formatRows(result.items, linkLine, {
        empty: "No links on this Node.",
        headers: ["LINK", "REVISION", "KIND", "TARGET", "LABEL"],
      });
    case "project.links.change.preview":
      return previewLines(result);
    case "project.links.change.confirm":
      return `${tab([result.link.linkId, result.link.state, result.link.revision, result.receipt.receiptId, result.delivery])}\n`;
  }
};
