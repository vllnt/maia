import type { ReceiptListResult } from "@maiaos/sdk";

import { tab } from "../command-line/index.js";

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

/** The page header, then one line per receipt. */
export const formatReceiptList = (result: CliReceiptListResult): string => {
  const header = tab([
    result.command,
    String(result.count),
    result.nextCursor ?? "-",
  ]);
  if (result.items.length === 0) return `${header}\n`;
  return `${header}\n${result.items
    .map((item) =>
      tab([
        item.commandId,
        item.method,
        item.state,
        item.target.type,
        item.target.id,
      ]),
    )
    .join("\n")}\n`;
};
