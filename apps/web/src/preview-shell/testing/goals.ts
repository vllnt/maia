/**
 * Prototype goals. Board fields follow the protocol; `projectId`,
 * `priority`, `progress` and `due` are fake (no protocol field yet).
 * Sessions reuse the shell mock's ids so a goal links to a real row.
 */

import {
  type Goal,
  type GoalActivity,
  type GoalBoardState,
  goalSessionsOf,
} from "../goals";

import { SAMPLE_VIEWER_ID } from "./roster";
import { PREVIEW_DATA } from "./workspace";

/** The time the preview reads as now, so ages never drift between server and browser. */
export const GOALS_NOW = "2026-11-25T22:00:00.000Z";

const ago = (minutes: number) =>
  new Date(Date.parse(GOALS_NOW) - minutes * 60_000).toISOString();

const H = 60;
const D = 24 * H;

type LogRow = readonly [
  minutesAgo: number,
  actorId: string,
  text: string,
  onBehalfOfId?: string,
];

const log = (id: string, rows: readonly LogRow[]): readonly GoalActivity[] =>
  rows.map(([minutes, actorId, text, onBehalfOfId], index) => ({
    actorId,
    at: ago(minutes),
    id: `${id}-a${String(index + 1)}`,
    ...(onBehalfOfId === undefined ? {} : { onBehalfOfId }),
    text,
  }));

type Seed = Partial<Goal> &
  Pick<Goal, "id" | "state" | "title"> & {
    readonly age: number;
    /** Who created it; the sample viewer when absent. */
    readonly by?: string;
  };

const goal = ({ age, by = SAMPLE_VIEWER_ID, ...seed }: Seed): Goal => ({
  activity: log(seed.id, [[age, by, "Created the goal"]]),
  createdAt: ago(age),
  description: "",
  labels: [],
  needs: [],
  path:
    seed.projectId === undefined ? "goals" : `projects/${seed.projectId}/goals`,
  priority: "normal",
  reviewerIds: [],
  sessionIds: seed.sessionId === undefined ? [] : [seed.sessionId],
  updatedAt: ago(Math.max(0, age - 30)),
  watcherIds: [],
  ...seed,
});

export const GOALS_MOCK: readonly Goal[] = [
  goal({
    activity: log("g-launch", [
      [6 * D, "person-noor", "Created the goal"],
      [
        5 * D,
        "agent-release",
        "Split it into four Project goals",
        "person-noor",
      ],
      [5 * D - 20, "person-noor", "Added Alex Rivera as reviewer"],
      [
        2 * H,
        "agent-release",
        "Started a Session and claimed the goal",
        "person-alex",
      ],
    ]),
    age: 6 * D,
    assigneeId: "agent-release",
    description:
      "Ship the tablet release of Pantry and Sample app together: store text, builds, release notes and the support page.",
    due: "2026-12-05",
    id: "g-launch",
    labels: [{ key: "release", value: "tablet" }, { key: "priority" }],
    priority: "high",
    progress: 45,
    reviewerIds: ["person-alex"],
    sessionId: "pantry-store-text",
    state: "claimed",
    title: "Launch the tablet release",
    watcherIds: ["team-mobile", "person-sam"],
  }),
  goal({
    age: 4 * D,
    assigneeId: "agent-triage",
    description:
      "Every piece of feedback older than two days gets an answer or a goal.",
    id: "g-feedback-zero",
    labels: [{ key: "support" }],
    progress: 70,
    sessionId: "sample-app-config",
    state: "claimed",
    title: "Answer every open feedback thread",
  }),
  goal({
    age: 3 * D,
    assigneeId: "agent-release",
    id: "g-changelog-site",
    labels: [{ key: "docs" }],
    needs: ["g-launch"],
    state: "waiting",
    title: "Publish the changelog page for the tablet release",
  }),
  goal({
    age: 2 * D,
    assigneeId: "agent-budget",
    by: "person-noor",
    description:
      "Compare the last three months of spend with the plan and flag what grew.",
    id: "g-quarter-budget",
    labels: [{ key: "finance" }],
    reviewerIds: ["person-noor"],
    state: "ready",
    title: "Review the quarter's budget",
    watcherIds: ["team-finance"],
  }),
  goal({
    age: 20 * H,
    assigneeId: "person-lea",
    by: "person-noor",
    id: "g-hiring-page",
    labels: [{ key: "people" }],
    priority: "low",
    state: "ready",
    title: "Refresh the hiring page",
  }),
  goal({
    age: 9 * D,
    assigneeId: "agent-triage",
    id: "g-support-macros",
    labels: [{ key: "support" }],
    result:
      "Twelve reply templates in the support inbox, each linked to its help page.",
    state: "completed",
    title: "Write reply templates for the common questions",
    updatedAt: ago(1 * D),
  }),
  goal({
    age: 7 * D,
    assigneeId: "agent-release",
    id: "g-old-builds",
    labels: [{ key: "release" }],
    reason:
      "The build service refused the cleanup: two builds are still in review.",
    state: "failed",
    title: "Clear out the expired test builds",
    updatedAt: ago(5 * H),
  }),
  // Pantry
  goal({
    age: 2 * D,
    assigneeId: "agent-store-text",
    id: "p-store-text",
    labels: [{ key: "release", value: "tablet" }],
    needs: [],
    progress: 60,
    projectId: "pantry",
    sessionId: "pantry-store-text",
    state: "claimed",
    title: "Write the store text for the tablet release",
  }),
  goal({
    age: 1 * D,
    assigneeId: "agent-release",
    id: "p-sync",
    labels: [{ key: "bug" }],
    progress: 30,
    projectId: "pantry",
    sessionId: "pantry-sync",
    state: "claimed",
    title: "Fix the sync retry on slow networks",
  }),
  goal({
    age: 5 * H,
    assigneeId: "agent-release",
    id: "p-build",
    labels: [{ key: "release" }],
    needs: ["p-store-text"],
    projectId: "pantry",
    state: "waiting",
    title: "Prepare the 1.9 build",
  }),
  goal({
    age: 3 * H,
    assigneeId: "agent-store-text",
    description: "Screens for the tablet sizes, light and dark.",
    id: "p-screens",
    labels: [{ key: "release", value: "tablet" }],
    projectId: "pantry",
    state: "ready",
    title: "Capture the store screenshots",
  }),
  goal({
    age: 40,
    assigneeId: "team-mobile",
    id: "p-onboarding",
    priority: "low",
    projectId: "pantry",
    state: "ready",
    title: "Explain the pantry scan on first launch",
  }),
  goal({
    age: 3 * D,
    assigneeId: "agent-release",
    id: "p-1-8",
    projectId: "pantry",
    result: "Build 1.8 is live in both stores.",
    sessionIds: ["pantry-build"],
    state: "completed",
    title: "Prepare the 1.8 build",
    updatedAt: ago(12 * H),
  }),
  goal({
    age: 4 * D,
    id: "p-cache",
    projectId: "pantry",
    result: "The offline cache fix is merged.",
    sessionIds: ["pantry-cache-review"],
    state: "completed",
    title: "Review the offline cache fix",
    updatedAt: ago(1 * D),
  }),
  goal({
    age: 5 * D,
    id: "p-camera",
    projectId: "pantry",
    result: "The camera button takes the whole circle as its tap area.",
    sessionIds: ["pantry-camera-tap"],
    state: "completed",
    title: "Fix the camera button tap area",
    updatedAt: ago(2 * D),
  }),
  // Harbor
  goal({
    age: 1 * D,
    assigneeId: "agent-release",
    id: "h-deps",
    labels: [{ key: "dependencies" }],
    progress: 50,
    projectId: "harbor",
    sessionId: "harbor-deps",
    state: "claimed",
    title: "Move to the new purchases library",
  }),
  goal({
    age: 2 * D,
    id: "h-token",
    projectId: "harbor",
    reason:
      "The feedback service rejects the rotated token; the Session stopped.",
    sessionIds: ["harbor-token"],
    state: "failed",
    title: "Fix the invalid token on feedback",
    updatedAt: ago(1 * H),
  }),
  goal({
    age: 6 * H,
    assigneeId: "agent-budget",
    id: "h-budget",
    projectId: "harbor",
    state: "blocked",
    title: "Add a yearly view to the budget",
  }),
  // Sample app
  goal({
    age: 2 * H,
    id: "t-focus",
    progress: 20,
    projectId: "sample-app",
    sessionId: "sample-app-time-line",
    state: "claimed",
    title: "Fix the current time line after midnight",
  }),
  goal({
    age: 1 * D,
    assigneeId: "agent-triage",
    id: "t-trial",
    projectId: "sample-app",
    state: "ready",
    title: "Settle one trial length for both plans",
  }),
];

/** The board the preview starts from; built on first use, so the shell's mock has loaded. */
export const goalBoardMockOf = (): GoalBoardState => ({
  goals: GOALS_MOCK,
  now: GOALS_NOW,
  sessions: goalSessionsOf(PREVIEW_DATA),
});
