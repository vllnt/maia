import type { PreviewData } from "../../..";
import { SYNC_OFFER, SYNC_QUESTION } from "../sessions";

import { recordOf } from "./record-of";

/** What each running or stopped Session is doing now, by Session id. */
export const TURNS: NonNullable<PreviewData["turns"]> = recordOf([
  [
    "harbor-token",
    {
      kind: "failed",
      reason: "The test environment refused the sign-in (401).",
    },
  ],
  ["pantry-store-text", { kind: "paused", resumes: "at 14:00" }],
  [
    "pantry-sync",
    {
      kind: "question",
      ...SYNC_OFFER,
      question: SYNC_QUESTION,
    },
  ],
  [
    "sample-app-time-line",
    { kind: "working", step: "Running the day view tests" },
  ],
]);
