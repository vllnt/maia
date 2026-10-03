import type { PortfolioRow } from "@maiaos/client-core/cockpit";

import { useDensity } from "../../shell";

import { distinctDetails, rowDetail, rowTitle } from "./row-title";

/**
 * Row titles and details for one list: the executor drops from the detail
 * inside a Project and on phones, and a short ID tells look-alikes apart.
 */
export const useRowText = (
  rows: readonly PortfolioRow[],
  inProject: boolean,
  now?: string,
) => {
  const compact = useDensity() === "compact";
  const title = (row: PortfolioRow) => rowTitle(row, inProject);
  const details = distinctDetails(
    rows,
    (row) => rowDetail(row, inProject || compact, now),
    title,
  );
  return {
    detail: (row: PortfolioRow) => details.get(row.sessionId) ?? "",
    title,
  };
};
