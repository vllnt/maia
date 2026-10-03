import type { ReceiptListResult } from "@maiaos/sdk";

import { formatRows, tab, withNextPage } from "../command-line/index.js";

type CliReceiptListItem = {
  readonly commandId: ReceiptListResult["items"][number]["commandId"];
  readonly createdAt: ReceiptListResult["items"][number]["createdAt"];
  readonly method: ReceiptListResult["items"][number]["method"];
  readonly receiptId: ReceiptListResult["items"][number]["receiptId"];
  readonly state: ReceiptListResult["items"][number]["state"];
  readonly target: ReceiptListResult["items"][number]["target"];
};

export type CliReceiptListResult = {
  readonly command: "receipt.list";
  readonly count: number;
  readonly items: readonly CliReceiptListItem[];
  readonly nextCursor?: ReceiptListResult["nextCursor"];
};

export const projectReceiptListItem = (
  item: ReceiptListResult["items"][number],
): CliReceiptListItem => ({
  commandId: item.commandId,
  createdAt: item.createdAt,
  method: item.method,
  receiptId: item.receiptId,
  state: item.state,
  target: {
    id: item.target.id,
    type: item.target.type,
  },
});

export const projectReceiptListResult = (
  value: ReceiptListResult,
): CliReceiptListResult => ({
  command: "receipt.list",
  count: value.items.length,
  items: value.items.map(projectReceiptListItem),
  ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
});

/** A table of receipts, then where the next page starts. */
export const formatReceiptList = (result: CliReceiptListResult): string =>
  withNextPage(
    formatRows(
      result.items,
      (item) =>
        tab([
          item.commandId,
          item.method,
          item.state,
          item.target.type,
          item.target.id,
        ]),
      {
        empty: "No receipts.",
        headers: ["COMMAND", "METHOD", "STATE", "TARGET", "TARGET ID"],
      },
    ),
    result.nextCursor,
  );
