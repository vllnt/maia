import type { SessionGoal } from "@maiaos/sdk";

/** What the Node sends for no value: the fixture holds the record as it arrives. */
const NONE = JSON.parse("null") as null;
const AT = "2026-12-05T10:00:00.000Z";

/** A child's goal at version 2: its first line marked done with its check, its second open. */
export const GOAL: SessionGoal = {
  budget: NONE,
  digest: `sha256:${"a".repeat(64)}`,
  dod: [
    {
      done: { at: AT, by: "actor_person", evidence: "ci" },
      line: 1,
      run: "pnpm test",
      text: "Tests pass.",
    },
    { done: NONE, line: 2, text: "Docs updated." },
  ],
  revision: "3",
  sessionId: "session_child",
  setAt: AT,
  state: "active",
  text: "Ship the slice.",
  version: 2,
};
