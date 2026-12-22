import type { SettledApproval } from "../../..";

const OUTCOMES: Readonly<Record<SettledApproval["outcome"], string>> = {
  answered: "Answered",
  approved: "Approved",
  cancelled: "Cancelled",
  declined: "Declined",
  expired: "Expired",
};

/** The time a request settled, in the reader's own clock: "Dec 7, 10:42 AM". */
export const settledTimeOf = (at: string): string => {
  const time = new Date(at);
  return Number.isNaN(time.getTime())
    ? at
    : time.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
};

/** How a request ended and who ended it: "Declined by You", "Expired". */
export const settledLineOf = ({ by, outcome }: SettledApproval): string =>
  outcome === "expired" || outcome === "cancelled"
    ? OUTCOMES[outcome]
    : `${OUTCOMES[outcome]} by ${by}`;
