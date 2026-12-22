/**
 * Sample Inbox items for "Maia Labs" and "Personal". They point at real
 * rows of the shell mock (Sessions, goals, Agents), so Enter opens a page
 * that exists. Times are relative to `INBOX_NOW`, so ages never drift
 * between the server and the browser.
 */

import type { InboxItem } from "../../inbox";

export const INBOX_NOW = "2026-11-25T23:30:00.000Z";

const ago = (minutes: number) =>
  new Date(Date.parse(INBOX_NOW) - minutes * 60_000).toISOString();

const LABS = "maia-labs";

const LABS_ITEMS: readonly InboxItem[] = [
  {
    actorId: "agent-release",
    at: ago(4),
    detail: "The release build passed every check on both tablets.",
    id: "in-approve-tag",
    kind: "approval",
    operation: {
      method: "session.turn.send",
      summary: "Push the release tag and open the release pull request",
      target: "Pantry · the release build Session",
    },
    place: {
      projectId: "pantry",
      sessionId: "pantry-build",
      workspaceId: LABS,
    },
    state: "open",
    summary: "asks to push the release tag",
    unread: true,
  },
  {
    actorId: "person-sam",
    at: ago(12),
    detail:
      "@Alex Rivera can you check the barcode fallback copy before I merge?",
    id: "in-mention-sam",
    kind: "mention",
    place: { projectId: "pantry", workspaceId: LABS },
    state: "open",
    summary: "mentioned you in the Pantry chat",
    unread: true,
  },
  {
    actorId: "agent-triage",
    at: ago(25),
    detail:
      "Two plans share one trial setting. Which one should keep the 14-day trial?",
    id: "in-question-trial",
    kind: "question",
    options: ["The yearly plan", "The monthly plan", "Both, 7 days each"],
    place: {
      projectId: "sample-app",
      sessionId: "sample-app-config",
      workspaceId: LABS,
    },
    state: "open",
    summary: "asked you a question",
    unread: true,
  },
  {
    actorId: "agent-budget",
    at: ago(48),
    id: "in-proposal-export",
    kind: "proposal",
    operation: {
      method: "routines.change.confirm",
      summary: "Pause the Routine “Weekly changelog” until 1 December",
      target: "Harbor · Weekly changelog",
    },
    place: { projectId: "harbor", workspaceId: LABS },
    reason: "It ran 6 times with no reader and costs the most of the Routines.",
    state: "open",
    summary: "proposes to pause a Routine",
    unread: false,
  },
  {
    actorId: "person-noor",
    at: ago(70),
    detail: "You own the store text and the screenshots for this one.",
    id: "in-assign-launch",
    kind: "assignment",
    place: { goalId: "g-launch", workspaceId: LABS },
    state: "open",
    summary: "assigned you a goal",
    unread: true,
  },
  {
    actorId: "person-lea",
    at: ago(95),
    detail:
      "The sandbox config changed the receipt URL; a second look would help.",
    id: "in-review-sandbox",
    kind: "review",
    place: {
      projectId: "harbor",
      sessionId: "harbor-sandbox",
      workspaceId: LABS,
    },
    state: "open",
    summary: "asked for your review",
    unread: false,
  },
  {
    actorId: "agent-release",
    at: ago(160),
    detail:
      "@Alex Rivera the time line fix is ready; it needs a check after midnight.",
    id: "in-mention-release",
    kind: "mention",
    place: {
      projectId: "sample-app",
      sessionId: "sample-app-time-line",
      workspaceId: LABS,
    },
    state: "open",
    summary: "mentioned you in a Session",
    unread: false,
  },
  {
    actorId: "team-mobile",
    at: ago(300),
    id: "in-assign-feedback",
    kind: "assignment",
    place: { goalId: "g-feedback-zero", workspaceId: LABS },
    snoozedUntil: ago(-600),
    state: "snoozed",
    summary: "assigned your Team a goal",
    unread: false,
  },
  {
    actorId: "person-noor",
    at: ago(1440),
    detail: "@Alex Rivera thanks for the budget numbers.",
    id: "in-mention-budget",
    kind: "mention",
    place: { goalId: "g-quarter-budget", workspaceId: LABS },
    state: "done",
    summary: "mentioned you on a goal",
    unread: false,
  },
  {
    actorId: "agent-triage",
    at: ago(2880),
    id: "in-approve-close",
    kind: "approval",
    operation: {
      method: "board.task.cancel",
      summary: "Close 3 duplicate feedback threads",
      target: "Ledger · 3 threads by id",
    },
    place: { projectId: "ledger", workspaceId: LABS },
    state: "done",
    summary: "asked to close duplicate threads",
    unread: false,
  },
];

const PERSONAL_ITEMS: readonly InboxItem[] = [
  {
    actorId: "agent-assistant",
    at: ago(120),
    detail: "Upload the laptop receipt, or skip that deduction?",
    id: "in-personal-taxes",
    kind: "question",
    options: ["Upload the receipt", "Skip the deduction"],
    place: { sessionId: "p-taxes", workspaceId: "personal" },
    state: "open",
    summary: "asked you a question",
    unread: true,
  },
];

/** The sample Inbox of a Workspace; one with no sample items is empty. */
export const inboxMockOf = (workspaceId: string): readonly InboxItem[] => {
  if (workspaceId === LABS) return LABS_ITEMS;
  return workspaceId === "personal" ? PERSONAL_ITEMS : [];
};
