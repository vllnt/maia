import type {
  ConnectionGrant,
  ConnectionGrantListResult,
  ConnectionGrantSetConfirmResult,
  ConnectionGrantSetPreviewResult,
  ConnectionPool,
  ConnectionPoolListResult,
  ConnectionPoolSetConfirmResult,
  ConnectionPoolSetPreviewResult,
  ConnectionScope,
} from "@maiaos/sdk";

import { formatRows, tab, withNextPage } from "../../command-line/index.js";

export type ConnectionAccessResult =
  | ConnectionGrantListResult
  | ConnectionGrantSetConfirmResult
  | ConnectionGrantSetPreviewResult
  | ConnectionPoolListResult
  | ConnectionPoolSetConfirmResult
  | ConnectionPoolSetPreviewResult;

/** JSON output is the lossless SDK result; text is one line per record. */
export type CliConnectionAccessResult = {
  readonly command: ConnectionAccessResult["method"];
  readonly result: ConnectionAccessResult;
};

const scopeCell = (scope: ConnectionScope): string =>
  `${scope.kind === "project" ? "project" : "container"}:${scope.id}`;

const grantLine = (grant: ConnectionGrant): string =>
  tab([
    grant.grantId,
    grant.connectionId,
    scopeCell(grant.scope),
    grant.state,
    `revision=${grant.revision}`,
  ]);

const poolLine = (pool: ConnectionPool): string =>
  tab([
    pool.poolId,
    scopeCell(pool.scope),
    pool.mode,
    pool.members.length === 0 ? "-" : pool.members.join(","),
    `revision=${pool.revision}`,
  ]);

/**
 * The record the change reads, then the proposed one with the command id and
 * expiry. Human text never carries the preview proof; `--json` does, for
 * confirmation.
 */
const grantPreviewLines = (result: ConnectionGrantSetPreviewResult): string =>
  [
    result.current === undefined
      ? tab([result.connectionId, scopeCell(result.scope), "none", "current"])
      : `${grantLine(result.current)}\tcurrent`,
    tab([
      result.connectionId,
      scopeCell(result.scope),
      result.granted ? "grant" : "revoke",
      "proposed",
      `command=${result.commandId}`,
      `expires=${result.expiresAt}`,
    ]),
  ].join("\n");

const poolPreviewLines = (result: ConnectionPoolSetPreviewResult): string =>
  [
    result.current === undefined
      ? tab([scopeCell(result.scope), "none", "current"])
      : `${poolLine(result.current)}\tcurrent`,
    tab([
      scopeCell(result.scope),
      result.mode,
      result.members.length === 0 ? "-" : result.members.join(","),
      "proposed",
      `command=${result.commandId}`,
      `expires=${result.expiresAt}`,
    ]),
  ].join("\n");

const confirmed = (
  line: string,
  result: {
    readonly delivery: string;
    readonly receipt: { readonly receiptId: string };
  },
): string => tab([line, result.receipt.receiptId, result.delivery]);

const formatLines = (result: ConnectionAccessResult): string => {
  switch (result.method) {
    case "connection.grant.list":
      return withNextPage(
        formatRows(result.items, grantLine, "No grants."),
        result.nextCursor,
      ).trimEnd();
    case "connection.pool.list":
      return withNextPage(
        formatRows(result.items, poolLine, "No pools."),
        result.nextCursor,
      ).trimEnd();
    case "connection.grant.set.preview":
      return grantPreviewLines(result);
    case "connection.pool.set.preview":
      return poolPreviewLines(result);
    case "connection.grant.set.confirm":
      return confirmed(grantLine(result.grant), result);
    case "connection.pool.set.confirm":
      return confirmed(poolLine(result.pool), result);
  }
};

export const formatConnectionAccessResult = ({
  result,
}: CliConnectionAccessResult): string => `${formatLines(result)}\n`;
