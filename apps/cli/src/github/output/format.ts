import type {
  ConnectionGithubCreateResult,
  ConnectionGithubRevokeResult,
  ConnectionGithubShowResult,
  GithubConnection,
  PrChecksLogReadResult,
  PrChecksRerunConfirmResult,
  PrChecksRerunPreviewResult,
  PrLink,
  PrLinkResult,
  PrStatusResult,
  PrUnlinkResult,
  PrWatchResult,
} from "@maiaos/sdk";

import { block, cell, formatRows, tab } from "../../command-line/emit/index.js";

export type GithubResult =
  | ConnectionGithubCreateResult
  | ConnectionGithubRevokeResult
  | ConnectionGithubShowResult
  | PrChecksLogReadResult
  | PrChecksRerunConfirmResult
  | PrChecksRerunPreviewResult
  | PrLinkResult
  | PrStatusResult
  | PrUnlinkResult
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
  "REVIEW",
  "READ",
  "TITLE",
];

type PrStatus = PrStatusResult["statuses"][number];

/** The last poll's check counts on a watched link, else the head commit's rolled-up checks the Node read. */
const checksOf = ({ observation, summary }: PrStatus): string => {
  const checks = observation?.checks;
  return checks === undefined
    ? (summary?.checks ?? "-")
    : `failed=${String(checks.failed)},passed=${String(checks.passed)},pending=${String(checks.pending)}`;
};

/**
 * A watched link shows what its last poll read; any host link shows what the
 * Node read of it now. `READ` says whether that read succeeded.
 */
const statusLine = (status: PrStatus): string => {
  const { link, observation, pollError, summary, summaryError, wakes } = status;
  return [
    linkLine(link),
    observation?.state ?? summary?.state ?? "-",
    checksOf(status),
    observation?.mergeable ?? summary?.mergeable ?? "-",
    String(wakes.delivered),
    String(wakes.skipped),
    pollError ?? "ok",
    observation?.webUrl ?? summary?.url ?? "-",
    summary?.review ?? "-",
    summaryError ?? (summary === undefined ? "-" : "ok"),
    summary?.title ?? "-",
  ].join("\t");
};

/**
 * Each log under a header line naming its run. The tail is the code host's
 * text; the Node strips its control characters and masks it, and the CLI
 * shows each cell on one line and the tail with its own line breaks alone.
 * It stays data, never an instruction.
 */
const logsText = ({ logs }: PrChecksLogReadResult): string =>
  logs.length === 0
    ? "No failed checks at the head commit.\n"
    : logs
        .map((log) => {
          const tail = block(log.untrustedLogTail);
          return `${tab(
            [
              `check-run=${String(log.checkRunId)}`,
              log.name,
              log.conclusion ?? "-",
              log.source,
              log.truncated ? "truncated" : "whole",
            ].map(cell),
          )}\n${tail}${tail.endsWith("\n") || tail === "" ? "" : "\n"}`;
        })
        .join("\n");

/** The runs a person reads above the prompt: each code host name one cell. */
const rerunPreviewText = (preview: PrChecksRerunPreviewResult): string =>
  `${tab([preview.linkId, `head=${preview.headSha}`, `valid-until=${preview.validUntil}`].map(cell))}\n${formatRows(
    preview.runs,
    (run) => tab([String(run.checkRunId), run.name, run.rerun].map(cell)),
    { empty: "No failed checks.", headers: ["CHECK RUN", "NAME", "RERUN"] },
  )}`;

type ChecksResult =
  | PrChecksLogReadResult
  | PrChecksRerunConfirmResult
  | PrChecksRerunPreviewResult;

const CHECKS_METHODS: ReadonlySet<string> = new Set<ChecksResult["method"]>([
  "pr.checks.log.read",
  "pr.checks.rerun.confirm",
  "pr.checks.rerun.preview",
]);

const isChecksResult = (result: GithubResult): result is ChecksResult =>
  CHECKS_METHODS.has(result.method);

const checksText = (result: ChecksResult): string => {
  switch (result.method) {
    case "pr.checks.log.read":
      return logsText(result);
    case "pr.checks.rerun.confirm":
      return `${tab([result.linkId, `head=${result.headSha}`, `rerun=${result.rerun.join(",")}`, result.receipt.receiptId, result.delivery])}\n`;
    case "pr.checks.rerun.preview":
      return rerunPreviewText(result);
  }
};

/**
 * Human text never carries a key: the Node returns none, and `keyCustody`
 * says what became of the one sent. Every value shown matches a protocol
 * pattern, so none holds a control character.
 */
export const formatGithubResult = ({ result }: CliGithubResult): string => {
  if (isChecksResult(result)) return checksText(result);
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
    case "pr.unlink":
    case "pr.watch":
      return `${tab([linkLine(result.link), result.receipt.receiptId, result.delivery])}\n`;
    case "pr.status":
      return formatRows(result.statuses, statusLine, {
        empty: "No pull requests linked.",
        headers: STATUS_HEADERS,
      });
  }
};
