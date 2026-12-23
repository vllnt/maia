import type {
  AnswerOption,
  ExecutorKind,
  SessionRow,
  SessionStatus,
} from "../../..";

import { RUNS_ON } from "./machines";

export const READY = "Ready for your next message";

/** The line under a plain row's title for each status. */
const statusLineOf = (status: SessionStatus) => {
  switch (status) {
    case "done":
      return "";
    case "failed":
      return "Stopped on an error";
    case "needs-you":
      return "Asked you a question";
    case "running":
      return "Working";
    case "idle":
    case "unread":
      return READY;
  }
};

/** The Agents that start Sessions, for the Sessions panel's "by Agent" grouping. */
export const STARTED_BY = {
  budget: { id: "agent-budget", name: "Budget reviewer" },
  release: { id: "agent-release", name: "Release manager" },
  storeText: { id: "agent-store-text", name: "Store text writer" },
  triage: { id: "agent-triage", name: "Feedback triage" },
} as const;

/** A plain row: id, title, status, short age and, when not `alpha`, the executor. */
export const row = ([id, title, status, age, executor = "alpha"]: readonly [
  string,
  string,
  SessionStatus,
  string,
  ExecutorKind?,
]): SessionRow => ({
  age,
  executor,
  ...RUNS_ON[executor],
  id,
  result: status === "done" ? "Merged and released." : "",
  status,
  statusLine: statusLineOf(status),
  title,
  when: `${age} ago`,
});

/** The answers a question offers, and the id of the one it suggests. */
type Offer = {
  readonly options: readonly AnswerOption[];
  readonly recommended: string;
};

/** A needs-you row that carries its question, which the Sessions panel shows with an Answer action. */
export const asking = (
  session: SessionRow,
  question: string,
  offer?: Offer,
): SessionRow => ({
  ...session,
  question,
  ...offer,
});

export const SYNC_QUESTION =
  "Retry for up to 2 minutes, or keep trying until the network returns?";
export const SYNC_OFFER: Offer = {
  options: [
    {
      hint: "Stops with an error if the network is still down.",
      id: "two-minutes",
      label: "Retry for up to 2 minutes",
    },
    {
      hint: "Can run for a long time on a bad connection.",
      id: "until-back",
      label: "Keep trying until the network returns",
    },
  ],
  recommended: "two-minutes",
};

/** A row an Agent started. */
export const startedBy = (
  session: SessionRow,
  agent: NonNullable<SessionRow["agent"]>,
): SessionRow => ({ ...session, agent });
