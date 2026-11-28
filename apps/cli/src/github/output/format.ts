import type {
  ConnectionGithubCreateResult,
  ConnectionGithubRevokeResult,
  ConnectionGithubShowResult,
  GithubConnection,
  PrLink,
  PrLinkResult,
  PrStatusResult,
  PrWatchResult,
} from "@maiaos/sdk";

import { formatRows, tab } from "../../command-line/emit/index.js";

export type GithubResult =
  | ConnectionGithubCreateResult
  | ConnectionGithubRevokeResult
  | ConnectionGithubShowResult
  | PrLinkResult
  | PrStatusResult
  | PrWatchResult;

/** JSON output is the lossless SDK result; text is one line per record. */
export type CliGithubResult = {
  readonly command: GithubResult["method"];
  readonly result: GithubResult;
};

const connectionLine = (connection: GithubConnection): string =>
  tab([
    connection.connectionId,
    connection.state,
    connection.revision,
    connection.name,
    `app=${String(connection.appId)}`,
    `installation=${String(connection.installationId)}`,
  ]);

const linkLine = (link: PrLink): string =>
  tab([
    link.linkId,
    `${link.repository}#${String(link.number)}`,
    link.sessionId,
    link.watching ? "watching" : "not-watching",
    link.revision,
    link.allowedAuthors.length === 0
      ? "authors=-"
      : `authors=${link.allowedAuthors.join(",")}`,
  ]);

const STATUS_HEADERS = [
  "LINK",
  "PULL REQUEST",
  "SESSION",
  "WATCH",
  "REVISION",
  "AUTHORS",
  "STATE",
  "CHECKS",
  "MERGEABLE",
  "WOKEN",
  "SKIPPED",
  "POLL",
  "ADDRESS",
];

const statusLine = ({
  link,
  observation,
  pollError,
  wakes,
}: PrStatusResult["statuses"][number]): string => {
  const { checks } = observation ?? {};
  return [
    linkLine(link),
    observation?.state ?? "-",
    checks === undefined
      ? "-"
      : `failed=${String(checks.failed)},passed=${String(checks.passed)},pending=${String(checks.pending)}`,
    observation?.mergeable ?? "-",
    String(wakes.delivered),
    String(wakes.skipped),
    pollError ?? "ok",
    observation?.webUrl ?? "-",
  ].join("\t");
};

/**
 * Human text never carries a key: the Node returns none, and `keyCustody`
 * says what became of the one sent. Every value shown matches a protocol
 * pattern, so none holds a control character.
 */
export const formatGithubResult = ({ result }: CliGithubResult): string => {
  switch (result.method) {
    case "connection.github.create":
      return `${tab([connectionLine(result.connection), result.keyCustody, result.receipt.receiptId, result.delivery])}\n`;
    case "connection.github.revoke":
      return `${tab([connectionLine(result.connection), result.receipt.receiptId, result.delivery])}\n`;
    case "connection.github.show":
      return formatRows(result.connections, connectionLine, {
        empty: "No GitHub Connections.",
        headers: [
          "CONNECTION",
          "STATE",
          "REVISION",
          "NAME",
          "APP",
          "INSTALLATION",
        ],
      });
    case "pr.link":
    case "pr.watch":
      return `${tab([linkLine(result.link), result.receipt.receiptId, result.delivery])}\n`;
    case "pr.status":
      return formatRows(result.statuses, statusLine, {
        empty: "No pull requests linked.",
        headers: STATUS_HEADERS,
      });
  }
};
